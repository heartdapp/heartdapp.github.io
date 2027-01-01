// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {Address} from "@openzeppelin/contracts/utils/Address.sol";
import {Math} from "@openzeppelin/contracts/utils/math/Math.sol";
import {SafeCast} from "@openzeppelin/contracts/utils/math/SafeCast.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";

interface IWETH is IERC20 {
    function deposit() external payable;
    function withdraw(uint256 amount) external;
}

interface ISwapRouter {
    struct ExactInputParams {
        bytes path;
        address recipient;
        uint256 amountIn;
        uint256 amountOutMinimum;
    }

    function multicall(uint256 deadline, bytes[] calldata data) external payable returns (bytes[] memory results);
    function sweepToken(address token, uint256 amountMinimum, address recipient) external payable;
    function swapExactTokensForTokens(
        uint256 amountIn,
        uint256 amountOutMin,
        address[] calldata path,
        address to
    ) external payable returns (uint256 amountOut);
    function swapExactTokensForTokensV1(
        uint256 amountIn,
        uint256 amountOutMin,
        address[] calldata path,
        address to
    ) external payable returns (uint256 amountOut);
    function swapExactTokensForTokensV2(
        uint256 amountIn,
        uint256 amountOutMin,
        address[] calldata path,
        address to
    ) external payable returns (uint256 amountOut);
    function exactInput(ExactInputParams calldata params) external payable returns (uint256 amountOut);
}

/**
 * @title TwapSwap
 * @notice Immutable, non-upgradeable, ownerless TWAP executor for Ethereum (1) and PulseChain (369),
 *         built on audited OpenZeppelin Contracts v5.7.0 primitives (`ReentrancyGuard`, `SafeERC20`,
 *         `Address`, `Math`, `SafeCast`).
 *
 * Security model:
 * - Zero admin keys, zero pause switches, zero proxy/upgrade paths, zero `selfdestruct`, zero protocol fees.
 * - ERC-20 orders are non-custodial pull-on-execute: unswapped tokens remain in the owner's wallet at all times.
 * - Native ETH/PLS orders wrap `totalAmount` into WETH/WPLS, track `totalEscrowedWrapped` with strict solvency
 *   invariants, refund unspent partial-fill dust, and refund all unswapped native balance on cancel.
 * - ERC-20 output tokens are delivered directly from the router to the immutable `order.owner` address and
 *   verified against `order.owner`'s actual net balance increase (single transfer fee on FoT tokens).
 * - Intermediate ERC-20 tokens entering any V3 hop are swept back to `order.owner` inside the router multicall.
 * - Keepers can ONLY trigger whitelisted exchange routers using strictly validated routes, cannot bypass
 *   `SameBlock`, `minInterval`, or `chunkSize`, and cannot fill below the owner's mandatory non-zero
 *   `minOutPerChunk` floor (prorated with upward rounding on smaller final chunks).
 * - Zero constructor arguments so CREATE2 deploys to the exact same address on Ethereum (1) and PulseChain (369).
 */
contract TwapSwap is ReentrancyGuard {
    using SafeERC20 for IERC20;
    using Address for address payable;
    using SafeCast for uint256;

    uint256 private constant ETHEREUM_CHAIN_ID = 1;
    uint256 private constant PULSECHAIN_CHAIN_ID = 369;

    address public constant ETHEREUM_WETH = 0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2;
    address public constant PULSECHAIN_WPLS = 0xA1077a294dDE1B09bB078844df40758a5D0f9a27;

    address public constant UNISWAP_ROUTER = 0x68b3465833fb72A70ecDF485E0e4C7bD8665Fc45;
    address public constant PULSEX_ROUTER = 0xDA9aBA4eACF54E0273f56dfFee6B8F1e20B23Bba;
    address public constant NINE_MM_ROUTER = 0xa9444246d80d6E3496C9242395213B4f22226a59;

    uint8 public constant KIND_UNISWAP_V2 = 0;
    uint8 public constant KIND_PULSEX_V1 = 1;
    uint8 public constant KIND_PULSEX_V2 = 2;
    uint8 public constant KIND_V3 = 3;

    uint32 public constant MIN_INTERVAL_SECONDS = 0;
    uint32 public constant MAX_INTERVAL_SECONDS = 7 days;
    uint32 public constant MAX_CHUNKS = 500;
    uint256 private constant MAX_RUNS = 4;
    uint256 private constant MAX_V2_PATH_LEN = 5;
    uint256 private constant MAX_V3_PATH_LEN = 20 + 4 * 23;

    struct HopRun {
        uint8 kind;
        address[] path;
        bytes v3Path;
    }

    struct Order {
        address owner;
        address keeper;
        address tokenIn;
        address tokenOut;
        uint256 totalAmount;
        uint256 remaining;
        uint256 chunkSize;
        uint256 minOutPerChunk;
        uint256 totalReceived;
        uint64 createdAt;
        uint64 lastExecutedAt;
        uint64 lastExecutedBlock;
        uint32 minInterval;
        uint32 totalChunks;
        uint32 filledChunks;
        bool active;
    }

    error UnsupportedChain();
    error InvalidTokens();
    error InvalidKeeper();
    error InvalidRecipient();
    error InvalidAmount();
    error InvalidInterval();
    error TooManyChunks();
    error InsufficientMsgValue();
    error OrderNotActive();
    error Unauthorized();
    error SameBlock();
    error IntervalNotElapsed(uint256 readyAt);
    error RouterNotAllowed();
    error InvalidRoute();
    error ZeroMinOut();
    error ZeroInput();
    error InsufficientOutput(uint256 received, uint256 minimum);
    error EscrowedBalanceViolated();
    error UnauthorizedNativeDeposit();

    event OrderCreated(
        uint256 indexed orderId,
        address indexed owner,
        address indexed keeper,
        address tokenIn,
        address tokenOut,
        uint256 totalAmount,
        uint256 chunkSize,
        uint32 minInterval,
        uint256 minOutPerChunk
    );

    event ChunkExecuted(
        uint256 indexed orderId,
        address indexed owner,
        uint256 amountIn,
        uint256 amountOut,
        uint256 remaining,
        uint32 filledChunks
    );

    event OrderCancelled(uint256 indexed orderId, address indexed owner, uint256 refundedNative);
    event KeeperUpdated(uint256 indexed orderId, address indexed owner, address indexed keeper);

    /// @notice Total wrapped native balance (WETH/WPLS) escrowed across all active native-input orders.
    uint256 public totalEscrowedWrapped;
    uint256 public nextOrderId;
    mapping(uint256 => Order) private _orders;
    mapping(address => uint256[]) private _ownerOrders;

    /// @notice Only accepts native coin unwrapped from canonical WETH/WPLS.
    receive() external payable {
        if (msg.sender != weth()) revert UnauthorizedNativeDeposit();
    }

    /// @notice Canonical wrapped native token for the active chain.
    function weth() public view returns (address) {
        if (block.chainid == ETHEREUM_CHAIN_ID) return ETHEREUM_WETH;
        if (block.chainid == PULSECHAIN_CHAIN_ID) return PULSECHAIN_WPLS;
        revert UnsupportedChain();
    }

    /// @notice Whether `router` is allowed for the active chain.
    function isAllowedRouter(address router) public view returns (bool) {
        if (block.chainid == ETHEREUM_CHAIN_ID) {
            return router == UNISWAP_ROUTER;
        }
        if (block.chainid == PULSECHAIN_CHAIN_ID) {
            return router == PULSEX_ROUTER || router == NINE_MM_ROUTER;
        }
        return false;
    }

    function getOrder(uint256 orderId) external view nonReentrantView returns (Order memory) {
        return _orders[orderId];
    }

    function getOwnerOrders(address owner) external view nonReentrantView returns (uint256[] memory) {
        return _ownerOrders[owner];
    }

    function getOwnerOrderCount(address owner) external view nonReentrantView returns (uint256) {
        return _ownerOrders[owner].length;
    }

    function getOwnerOrdersSlice(address owner, uint256 offset, uint256 limit)
        external
        view
        nonReentrantView
        returns (uint256[] memory slice)
    {
        uint256[] storage all = _ownerOrders[owner];
        uint256 total = all.length;
        if (offset >= total || limit == 0) return new uint256[](0);
        uint256 count = Math.min(limit, total - offset);
        slice = new uint256[](count);
        for (uint256 i = 0; i < count; i++) {
            slice[i] = all[offset + i];
        }
    }

    /**
     * @notice Creates a new TWAP order.
     * @param tokenIn ERC-20 token to sell, or `address(0)` for native ETH/PLS.
     * @param tokenOut ERC-20 token to receive, or `address(0)` for native ETH/PLS.
     * @param totalAmount Total input amount across all chunks.
     * @param chunkSize Maximum input amount per chunk.
     * @param minInterval Minimum seconds between chunk executions (`0` = at most once per block).
     * @param minOutPerChunk Mandatory non-zero on-chain floor for a full chunk (prorated upward on final chunk).
     * @param keeper Address permitted to call `executeChunk` (e.g., browser's ephemeral gas-only key).
     * @dev For ERC-20 `tokenIn`, all `msg.value` is forwarded to `keeper` as gas stipend and tokens remain
     *      in `msg.sender`'s wallet. For native `tokenIn == address(0)`, `totalAmount` of `msg.value` is
     *      wrapped into WETH/WPLS and any excess (`msg.value - totalAmount`) is forwarded to `keeper`.
     */
    function createOrder(
        address tokenIn,
        address tokenOut,
        uint256 totalAmount,
        uint256 chunkSize,
        uint32 minInterval,
        uint256 minOutPerChunk,
        address keeper
    ) external payable nonReentrant returns (uint256 orderId) {
        address wrapped = weth();
        if (tokenIn == tokenOut || tokenIn == address(this) || tokenOut == address(this)) {
            revert InvalidTokens();
        }
        if ((tokenIn == address(0) && tokenOut == wrapped) || (tokenIn == wrapped && tokenOut == address(0))) {
            revert InvalidTokens();
        }
        if (tokenIn != address(0) && tokenIn.code.length == 0) revert InvalidTokens();
        if (tokenOut != address(0) && tokenOut.code.length == 0) revert InvalidTokens();
        if (keeper == address(0) || keeper == address(this)) revert InvalidKeeper();
        if (totalAmount == 0 || chunkSize == 0 || chunkSize > totalAmount) revert InvalidAmount();
        if (minOutPerChunk == 0) revert ZeroMinOut();
        if (minInterval < MIN_INTERVAL_SECONDS || minInterval > MAX_INTERVAL_SECONDS) revert InvalidInterval();

        uint256 chunks = Math.ceilDiv(totalAmount, chunkSize);
        if (chunks > MAX_CHUNKS) revert TooManyChunks();

        uint256 gasStipend;
        if (tokenIn == address(0)) {
            if (msg.value < totalAmount) revert InsufficientMsgValue();
            gasStipend = msg.value - totalAmount;
            totalEscrowedWrapped += totalAmount;
        } else {
            gasStipend = msg.value;
        }

        // Effects before interactions (CEI).
        orderId = ++nextOrderId;
        _orders[orderId] = Order({
            owner: msg.sender,
            keeper: keeper,
            tokenIn: tokenIn,
            tokenOut: tokenOut,
            totalAmount: totalAmount,
            remaining: totalAmount,
            chunkSize: chunkSize,
            minOutPerChunk: minOutPerChunk,
            totalReceived: 0,
            createdAt: block.timestamp.toUint64(),
            lastExecutedAt: 0,
            lastExecutedBlock: 0,
            minInterval: minInterval,
            totalChunks: chunks.toUint32(),
            filledChunks: 0,
            active: true
        });
        _ownerOrders[msg.sender].push(orderId);

        emit OrderCreated(
            orderId, msg.sender, keeper, tokenIn, tokenOut, totalAmount, chunkSize, minInterval, minOutPerChunk
        );

        // External interactions last.
        if (tokenIn == address(0)) {
            IWETH(wrapped).deposit{value: totalAmount}();
            _assertEscrowSolvent(wrapped);
        }
        if (gasStipend > 0) {
            payable(keeper).sendValue(gasStipend);
        }
    }

    /**
     * @notice Executes the next chunk of an active TWAP order.
     * @param orderId Order identifier.
     * @param router Whitelisted exchange router on this chain.
     * @param runs Validated swap hop runs from `tokenIn` to `tokenOut`.
     * @param minOut Live slippage-protected minimum output for this chunk (bounded below by `minOutPerChunk`).
     */
    function executeChunk(uint256 orderId, address router, HopRun[] calldata runs, uint256 minOut)
        external
        nonReentrant
        returns (uint256 received)
    {
        Order storage order = _orders[orderId];
        if (!order.active || order.remaining == 0) revert OrderNotActive();
        if (msg.sender != order.keeper && msg.sender != order.owner) revert Unauthorized();
        if (!isAllowedRouter(router)) revert RouterNotAllowed();

        if (order.lastExecutedBlock != 0 && block.number <= order.lastExecutedBlock) {
            revert SameBlock();
        }
        if (order.lastExecutedAt != 0 && order.minInterval != 0) {
            uint256 readyAt = uint256(order.lastExecutedAt) + uint256(order.minInterval);
            if (block.timestamp < readyAt) revert IntervalNotElapsed(readyAt);
        }

        address wrapped = weth();
        address swapIn = order.tokenIn == address(0) ? wrapped : order.tokenIn;
        address swapOut = order.tokenOut == address(0) ? wrapped : order.tokenOut;
        _validateRuns(router, runs, swapIn, swapOut);

        uint256 chunkIn = Math.min(order.remaining, order.chunkSize);
        uint256 effectiveMinOut = _effectiveMinOut(order.minOutPerChunk, chunkIn, order.chunkSize, minOut);

        // Effects before interactions (CEI).
        order.remaining -= chunkIn;
        order.filledChunks += 1;
        order.lastExecutedAt = block.timestamp.toUint64();
        order.lastExecutedBlock = block.number.toUint64();
        if (order.remaining == 0) {
            order.active = false;
        }
        if (order.tokenIn == address(0)) {
            totalEscrowedWrapped -= chunkIn;
        }

        received = _swapAndDeliver(order, wrapped, router, runs, chunkIn, effectiveMinOut);
        order.totalReceived += received;

        _assertEscrowSolvent(wrapped);

        emit ChunkExecuted(orderId, order.owner, chunkIn, received, order.remaining, order.filledChunks);
    }

    /**
     * @notice Cancels an active TWAP order and refunds any unswapped native balance to `order.owner`.
     */
    function cancelOrder(uint256 orderId) external nonReentrant {
        _cancelOrder(orderId, msg.sender);
    }

    /**
     * @notice Cancels an active TWAP order and sends any unswapped native refund to `recipient`.
     * @dev Useful for smart-contract owners whose own `receive()` rejects native ETH/PLS transfers.
     */
    function cancelOrderTo(uint256 orderId, address recipient) external nonReentrant {
        if (recipient == address(0) || recipient == address(this)) revert InvalidRecipient();
        _cancelOrder(orderId, recipient);
    }

    /**
     * @notice Rotates (or tops up gas for) the keeper address of an active order.
     *         Any `msg.value` is forwarded to `newKeeper` as a gas stipend.
     */
    function setKeeper(uint256 orderId, address newKeeper) external payable nonReentrant {
        Order storage order = _orders[orderId];
        if (msg.sender != order.owner) revert Unauthorized();
        if (!order.active) revert OrderNotActive();
        if (newKeeper == address(0) || newKeeper == address(this)) revert InvalidKeeper();

        order.keeper = newKeeper;
        emit KeeperUpdated(orderId, order.owner, newKeeper);

        if (msg.value > 0) {
            payable(newKeeper).sendValue(msg.value);
        }
    }

    function _cancelOrder(uint256 orderId, address refundRecipient) private {
        Order storage order = _orders[orderId];
        if (msg.sender != order.owner) revert Unauthorized();
        if (!order.active) revert OrderNotActive();

        uint256 unswapped = order.remaining;
        order.active = false;
        order.remaining = 0;

        uint256 refundedNative = 0;
        if (order.tokenIn == address(0) && unswapped > 0) {
            refundedNative = unswapped;
            totalEscrowedWrapped -= unswapped;
            address wrapped = weth();
            emit OrderCancelled(orderId, order.owner, refundedNative);
            IWETH(wrapped).withdraw(unswapped);
            _assertEscrowSolvent(wrapped);
            payable(refundRecipient).sendValue(unswapped);
            return;
        }

        emit OrderCancelled(orderId, order.owner, 0);
    }

    function _effectiveMinOut(uint256 minOutPerChunk, uint256 chunkIn, uint256 chunkSize, uint256 minOut)
        private
        pure
        returns (uint256 effective)
    {
        // Round upward in the owner's favor on smaller final chunks so the floor never truncates to 0.
        uint256 floorOut = Math.mulDiv(minOutPerChunk, chunkIn, chunkSize, Math.Rounding.Ceil);
        effective = Math.max(minOut, floorOut);
        if (effective == 0) revert ZeroMinOut();
    }

    struct SwapCtx {
        address router;
        address swapIn;
        address swapOut;
        address owner;
        address outRecipient;
        uint256 actualIn;
        uint256 effectiveMinOut;
    }

    function _swapAndDeliver(
        Order storage order,
        address wrapped,
        address router,
        HopRun[] calldata runs,
        uint256 chunkIn,
        uint256 effectiveMinOut
    ) private returns (uint256 received) {
        bool nativeIn = order.tokenIn == address(0);
        bool nativeOut = order.tokenOut == address(0);
        address owner = order.owner;
        address swapIn = nativeIn ? wrapped : order.tokenIn;
        address swapOut = nativeOut ? wrapped : order.tokenOut;

        uint256 inBefore = IERC20(swapIn).balanceOf(address(this));
        {
            uint256 actualIn = nativeIn ? chunkIn : _pullInput(swapIn, owner, chunkIn, inBefore);
            SwapCtx memory ctx = SwapCtx({
                router: router,
                swapIn: swapIn,
                swapOut: swapOut,
                owner: owner,
                outRecipient: nativeOut ? address(this) : owner,
                actualIn: actualIn,
                effectiveMinOut: effectiveMinOut
            });
            received = _runRouter(ctx, runs);
        }

        // Refund any unspent input dust back to owner (e.g. partial V3 fill) without touching other orders' escrow.
        uint256 inAfter = IERC20(swapIn).balanceOf(address(this));
        if (nativeIn) {
            uint256 expectedAfter = inBefore - chunkIn;
            if (inAfter < expectedAfter) revert EscrowedBalanceViolated();
            if (inAfter > expectedAfter) {
                uint256 unspent = inAfter - expectedAfter;
                IWETH(wrapped).withdraw(unspent);
                payable(owner).sendValue(unspent);
            }
        } else if (inAfter > inBefore) {
            IERC20(swapIn).safeTransfer(owner, inAfter - inBefore);
        }

        if (nativeOut) {
            IWETH(wrapped).withdraw(received);
            payable(owner).sendValue(received);
        }
    }

    function _pullInput(address swapIn, address owner, uint256 chunkIn, uint256 inBefore)
        private
        returns (uint256 actualIn)
    {
        IERC20(swapIn).safeTransferFrom(owner, address(this), chunkIn);
        uint256 inAfter = IERC20(swapIn).balanceOf(address(this));
        if (inAfter <= inBefore) revert ZeroInput();
        actualIn = inAfter - inBefore;
    }

    function _runRouter(SwapCtx memory ctx, HopRun[] calldata runs) private returns (uint256 received) {
        uint256 outBefore = IERC20(ctx.swapOut).balanceOf(ctx.outRecipient);
        IERC20(ctx.swapIn).forceApprove(ctx.router, ctx.actualIn);
        ISwapRouter(ctx.router).multicall(block.timestamp, _encodeCalls(ctx, runs));
        IERC20(ctx.swapIn).forceApprove(ctx.router, 0);
        uint256 outAfter = IERC20(ctx.swapOut).balanceOf(ctx.outRecipient);
        if (outAfter < outBefore) revert InsufficientOutput(0, ctx.effectiveMinOut);
        received = outAfter - outBefore;
        if (received < ctx.effectiveMinOut) revert InsufficientOutput(received, ctx.effectiveMinOut);
    }

    function _assertEscrowSolvent(address wrapped) private view {
        if (totalEscrowedWrapped > 0 && IERC20(wrapped).balanceOf(address(this)) < totalEscrowedWrapped) {
            revert EscrowedBalanceViolated();
        }
    }

    function _validateRuns(address router, HopRun[] calldata runs, address expectedIn, address expectedOut)
        private
        pure
    {
        uint256 len = runs.length;
        if (len == 0 || len > MAX_RUNS) revert InvalidRoute();

        address cursor = expectedIn;
        for (uint256 i = 0; i < len; i++) {
            HopRun calldata run = runs[i];
            address runIn;
            address runOut;
            if (run.kind == KIND_V3) {
                if (router != UNISWAP_ROUTER && router != NINE_MM_ROUTER) revert InvalidRoute();
                if (run.path.length != 0) revert InvalidRoute();
                (runIn, runOut) = _validateV3Path(run.v3Path);
            } else {
                if (run.v3Path.length != 0) revert InvalidRoute();
                if (run.kind == KIND_UNISWAP_V2) {
                    if (router != UNISWAP_ROUTER && router != NINE_MM_ROUTER) revert InvalidRoute();
                } else if (run.kind == KIND_PULSEX_V1 || run.kind == KIND_PULSEX_V2) {
                    if (router != PULSEX_ROUTER) revert InvalidRoute();
                } else {
                    revert InvalidRoute();
                }
                (runIn, runOut) = _validateV2Path(run.path);
            }
            if (runIn != cursor) revert InvalidRoute();
            cursor = runOut;
        }
        if (cursor != expectedOut) revert InvalidRoute();
    }

    function _validateV2Path(address[] calldata path) private pure returns (address first, address last) {
        uint256 pathLen = path.length;
        if (pathLen < 2 || pathLen > MAX_V2_PATH_LEN) revert InvalidRoute();
        first = path[0];
        if (first == address(0)) revert InvalidRoute();
        address prev = first;
        for (uint256 j = 1; j < pathLen; j++) {
            address next = path[j];
            if (next == address(0) || next == prev) revert InvalidRoute();
            prev = next;
        }
        last = prev;
    }

    function _validateV3Path(bytes calldata path) private pure returns (address first, address last) {
        uint256 bytesLen = path.length;
        if (bytesLen < 43 || bytesLen > MAX_V3_PATH_LEN || (bytesLen - 20) % 23 != 0) {
            revert InvalidRoute();
        }
        first = _readAddress(path, 0);
        if (first == address(0)) revert InvalidRoute();
        address prev = first;
        uint256 offset = 20;
        while (offset < bytesLen) {
            uint24 fee = _readFee(path, offset);
            address next = _readAddress(path, offset + 3);
            if (fee == 0 || next == address(0) || next == prev) revert InvalidRoute();
            prev = next;
            offset += 23;
        }
        last = prev;
    }

    function _encodeCalls(SwapCtx memory ctx, HopRun[] calldata runs) private pure returns (bytes[] memory calls) {
        (address[] memory sweeps, uint256 sweepCount) = _collectV3Sweeps(runs, ctx.swapIn, ctx.swapOut);
        uint256 len = runs.length;
        calls = new bytes[](len + sweepCount);

        for (uint256 i = 0; i < len; i++) {
            calls[i] = _encodeSingleRun(
                runs[i],
                i == 0 ? ctx.actualIn : 0,
                i == len - 1 ? ctx.effectiveMinOut : 0,
                i == len - 1 ? ctx.outRecipient : ctx.router
            );
        }

        for (uint256 s = 0; s < sweepCount; s++) {
            calls[len + s] = abi.encodeCall(ISwapRouter.sweepToken, (sweeps[s], 0, ctx.owner));
        }
    }

    function _encodeSingleRun(HopRun calldata run, uint256 amount, uint256 least, address recipient)
        private
        pure
        returns (bytes memory)
    {
        if (run.kind == KIND_V3) {
            return abi.encodeCall(
                ISwapRouter.exactInput,
                (
                    ISwapRouter.ExactInputParams({
                        path: run.v3Path,
                        recipient: recipient,
                        amountIn: amount,
                        amountOutMinimum: least
                    })
                )
            );
        }
        if (run.kind == KIND_UNISWAP_V2) {
            return abi.encodeCall(ISwapRouter.swapExactTokensForTokens, (amount, least, run.path, recipient));
        }
        if (run.kind == KIND_PULSEX_V1) {
            return abi.encodeCall(ISwapRouter.swapExactTokensForTokensV1, (amount, least, run.path, recipient));
        }
        return abi.encodeCall(ISwapRouter.swapExactTokensForTokensV2, (amount, least, run.path, recipient));
    }

    function _collectV3Sweeps(HopRun[] calldata runs, address swapIn, address swapOut)
        private
        pure
        returns (address[] memory sweeps, uint256 sweepCount)
    {
        sweeps = new address[](MAX_RUNS * 4);
        uint256 len = runs.length;
        for (uint256 i = 0; i < len; i++) {
            HopRun calldata run = runs[i];
            if (run.kind != KIND_V3) continue;
            // Any intermediate ERC-20 custodied by the router entering a V3 hop can remain unspent on partial fills.
            if (i > 0) {
                sweepCount = _pushUniqueSweep(sweeps, sweepCount, _readAddress(run.v3Path, 0), swapIn, swapOut);
            }
            uint256 bytesLen = run.v3Path.length;
            for (uint256 offset = 23; offset + 20 < bytesLen; offset += 23) {
                sweepCount = _pushUniqueSweep(sweeps, sweepCount, _readAddress(run.v3Path, offset), swapIn, swapOut);
            }
        }
    }

    function _pushUniqueSweep(
        address[] memory sweeps,
        uint256 sweepCount,
        address token,
        address swapIn,
        address swapOut
    ) private pure returns (uint256) {
        if (token == swapIn || token == swapOut) return sweepCount;
        for (uint256 k = 0; k < sweepCount; k++) {
            if (sweeps[k] == token) return sweepCount;
        }
        sweeps[sweepCount] = token;
        return sweepCount + 1;
    }

    function _readAddress(bytes calldata path, uint256 offset) private pure returns (address addr) {
        assembly {
            addr := shr(96, calldataload(add(path.offset, offset)))
        }
    }

    function _readFee(bytes calldata path, uint256 offset) private pure returns (uint24 fee) {
        assembly {
            fee := shr(232, calldataload(add(path.offset, offset)))
        }
    }
}
