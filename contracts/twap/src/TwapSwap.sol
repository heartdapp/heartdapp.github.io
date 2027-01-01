// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

interface IERC20 {
    function balanceOf(address account) external view returns (uint256);
    function approve(address spender, uint256 amount) external returns (bool);
    function transfer(address to, uint256 amount) external returns (bool);
    function transferFrom(address from, address to, uint256 amount) external returns (bool);
}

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
 * @notice Immutable, non-upgradeable, ownerless TWAP executor for Ethereum and PulseChain.
 *
 * Security model:
 * - ERC-20 orders are pull-on-execute: unswapped tokens remain in the owner's wallet at all times.
 * - Native ETH/PLS orders wrap `totalAmount` into WETH/WPLS and refund unswapped native balance on cancel.
 * - Output tokens are ALWAYS delivered directly to the immutable `order.owner` address.
 * - Keepers can ONLY trigger whitelisted exchange routers using strictly validated swap runs, cannot bypass
 *   `minInterval` or `chunkSize`, and cannot fill below the owner's on-chain `minOutPerChunk` floor.
 * - Zero constructor arguments so CREATE2 deploys to the exact same address on Ethereum (1) and PulseChain (369).
 */
contract TwapSwap {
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
    error TokenCallFailed();
    error NativeTransferFailed();
    error Reentrancy();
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

    uint256 private _locked;
    uint256 public nextOrderId;
    mapping(uint256 => Order) private _orders;
    mapping(address => uint256[]) private _ownerOrders;

    modifier nonReentrant() {
        if (_locked == 2) revert Reentrancy();
        _locked = 2;
        _;
        _locked = 1;
    }

    /// @notice Only accepts native coin from WETH/WPLS `withdraw()`.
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

    function getOrder(uint256 orderId) external view returns (Order memory) {
        return _orders[orderId];
    }

    function getOwnerOrders(address owner) external view returns (uint256[] memory) {
        return _ownerOrders[owner];
    }

    /**
     * @notice Creates a new TWAP order.
     * @param tokenIn ERC-20 token to sell, or `address(0)` for native ETH/PLS.
     * @param tokenOut ERC-20 token to receive, or `address(0)` for native ETH/PLS.
     * @param totalAmount Total input amount across all chunks.
     * @param chunkSize Maximum input amount per chunk.
     * @param minInterval Minimum seconds between chunk executions.
     * @param minOutPerChunk Hard on-chain minimum output for a full chunk (prorated on smaller final chunk).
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
        if (tokenIn == tokenOut) revert InvalidTokens();
        if ((tokenIn == address(0) && tokenOut == wrapped) || (tokenIn == wrapped && tokenOut == address(0))) {
            revert InvalidTokens();
        }
        if (tokenIn != address(0) && tokenIn.code.length == 0) revert InvalidTokens();
        if (tokenOut != address(0) && tokenOut.code.length == 0) revert InvalidTokens();
        if (keeper == address(0) || keeper == address(this)) revert InvalidKeeper();
        if (totalAmount == 0 || chunkSize == 0 || chunkSize > totalAmount) revert InvalidAmount();
        if (minInterval < MIN_INTERVAL_SECONDS || minInterval > MAX_INTERVAL_SECONDS) revert InvalidInterval();

        uint256 chunks = ((totalAmount - 1) / chunkSize) + 1;
        if (chunks > MAX_CHUNKS) revert TooManyChunks();

        uint256 gasStipend;
        if (tokenIn == address(0)) {
            if (msg.value < totalAmount) revert InsufficientMsgValue();
            gasStipend = msg.value - totalAmount;
            IWETH(wrapped).deposit{value: totalAmount}();
        } else {
            gasStipend = msg.value;
        }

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
            createdAt: uint64(block.timestamp),
            lastExecutedAt: 0,
            lastExecutedBlock: 0,
            minInterval: minInterval,
            totalChunks: uint32(chunks),
            filledChunks: 0,
            active: true
        });
        _ownerOrders[msg.sender].push(orderId);

        emit OrderCreated(
            orderId, msg.sender, keeper, tokenIn, tokenOut, totalAmount, chunkSize, minInterval, minOutPerChunk
        );

        if (gasStipend > 0) {
            _safeTransferNative(keeper, gasStipend);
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

        uint256 chunkIn = order.remaining < order.chunkSize ? order.remaining : order.chunkSize;
        uint256 effectiveMinOut = _effectiveMinOut(order.minOutPerChunk, chunkIn, order.chunkSize, minOut);

        // Effects before interactions (CEI).
        order.remaining -= chunkIn;
        order.filledChunks += 1;
        order.lastExecutedAt = uint64(block.timestamp);
        order.lastExecutedBlock = uint64(block.number);
        if (order.remaining == 0) {
            order.active = false;
        }

        received = _swapAndDeliver(order, router, runs, chunkIn, effectiveMinOut);
        order.totalReceived += received;

        emit ChunkExecuted(orderId, order.owner, chunkIn, received, order.remaining, order.filledChunks);
    }

    function _effectiveMinOut(uint256 minOutPerChunk, uint256 chunkIn, uint256 chunkSize, uint256 minOut)
        private
        pure
        returns (uint256 effective)
    {
        uint256 floorOut = _mulDiv(minOutPerChunk, chunkIn, chunkSize);
        effective = minOut > floorOut ? minOut : floorOut;
        if (effective == 0) revert ZeroMinOut();
    }

    function _swapAndDeliver(
        Order storage order,
        address router,
        HopRun[] calldata runs,
        uint256 chunkIn,
        uint256 effectiveMinOut
    ) private returns (uint256 received) {
        address wrapped = weth();
        address swapIn = order.tokenIn == address(0) ? wrapped : order.tokenIn;
        address swapOut = order.tokenOut == address(0) ? wrapped : order.tokenOut;

        uint256 inBefore = IERC20(swapIn).balanceOf(address(this));
        {
            uint256 actualIn =
                order.tokenIn == address(0) ? chunkIn : _pullInput(swapIn, order.owner, chunkIn, inBefore);
            received = _runRouter(router, runs, swapIn, swapOut, actualIn, effectiveMinOut);
        }

        // Refund any unspent ERC-20 input dust back to owner (e.g. partial V3 fill).
        if (order.tokenIn != address(0)) {
            uint256 inAfter = IERC20(swapIn).balanceOf(address(this));
            if (inAfter > inBefore) {
                _safeTransfer(swapIn, order.owner, inAfter - inBefore);
            }
        }

        if (order.tokenOut == address(0)) {
            IWETH(wrapped).withdraw(received);
            _safeTransferNative(order.owner, received);
        } else {
            _safeTransfer(swapOut, order.owner, received);
        }
    }

    function _pullInput(address swapIn, address owner, uint256 chunkIn, uint256 inBefore)
        private
        returns (uint256 actualIn)
    {
        _safeTransferFrom(swapIn, owner, address(this), chunkIn);
        actualIn = IERC20(swapIn).balanceOf(address(this)) - inBefore;
        if (actualIn == 0) revert ZeroInput();
    }

    function _runRouter(
        address router,
        HopRun[] calldata runs,
        address swapIn,
        address swapOut,
        uint256 actualIn,
        uint256 effectiveMinOut
    ) private returns (uint256 received) {
        uint256 outBefore = IERC20(swapOut).balanceOf(address(this));
        _safeForceApprove(swapIn, router, actualIn);
        ISwapRouter(router).multicall(block.timestamp, _encodeCalls(router, runs, actualIn, effectiveMinOut));
        _safeForceApprove(swapIn, router, 0);
        received = IERC20(swapOut).balanceOf(address(this)) - outBefore;
        if (received < effectiveMinOut) revert InsufficientOutput(received, effectiveMinOut);
    }

    /**
     * @notice Cancels an active TWAP order. Only callable by `order.owner`.
     *         For native `tokenIn == address(0)`, unwraps and refunds all remaining native balance.
     */
    function cancelOrder(uint256 orderId) external nonReentrant {
        Order storage order = _orders[orderId];
        if (msg.sender != order.owner) revert Unauthorized();
        if (!order.active) revert OrderNotActive();

        uint256 unswapped = order.remaining;
        order.active = false;
        order.remaining = 0;

        uint256 refundedNative = 0;
        if (order.tokenIn == address(0) && unswapped > 0) {
            refundedNative = unswapped;
            IWETH(weth()).withdraw(unswapped);
            _safeTransferNative(order.owner, unswapped);
        }

        emit OrderCancelled(orderId, order.owner, refundedNative);
    }

    /**
     * @notice Rotates the ephemeral keeper address for an active order (e.g. switching browsers/devices).
     *         Any `msg.value` is forwarded to `newKeeper` as a fresh gas stipend.
     */
    function setKeeper(uint256 orderId, address newKeeper) external payable nonReentrant {
        Order storage order = _orders[orderId];
        if (msg.sender != order.owner) revert Unauthorized();
        if (!order.active) revert OrderNotActive();
        if (newKeeper == address(0) || newKeeper == address(this)) revert InvalidKeeper();

        order.keeper = newKeeper;
        emit KeeperUpdated(orderId, order.owner, newKeeper);

        if (msg.value > 0) {
            _safeTransferNative(newKeeper, msg.value);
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
                if (run.path.length != 0) revert InvalidRoute();
                uint256 bytesLen = run.v3Path.length;
                if (bytesLen < 43 || bytesLen > MAX_V3_PATH_LEN || (bytesLen - 20) % 23 != 0) {
                    revert InvalidRoute();
                }
                (runIn, runOut) = _v3Endpoints(run.v3Path);
            } else {
                if (run.v3Path.length != 0) revert InvalidRoute();
                if (run.kind == KIND_UNISWAP_V2) {
                    if (router != UNISWAP_ROUTER && router != NINE_MM_ROUTER) revert InvalidRoute();
                } else if (run.kind == KIND_PULSEX_V1 || run.kind == KIND_PULSEX_V2) {
                    if (router != PULSEX_ROUTER) revert InvalidRoute();
                } else {
                    revert InvalidRoute();
                }
                uint256 pathLen = run.path.length;
                if (pathLen < 2 || pathLen > MAX_V2_PATH_LEN) revert InvalidRoute();
                runIn = run.path[0];
                runOut = run.path[pathLen - 1];
            }
            if (runIn != cursor) revert InvalidRoute();
            cursor = runOut;
        }
        if (cursor != expectedOut) revert InvalidRoute();
    }

    function _encodeCalls(address router, HopRun[] calldata runs, uint256 actualIn, uint256 effectiveMinOut)
        private
        view
        returns (bytes[] memory calls)
    {
        uint256 len = runs.length;
        calls = new bytes[](len);
        for (uint256 i = 0; i < len; i++) {
            HopRun calldata run = runs[i];
            uint256 amount = i == 0 ? actualIn : 0;
            bool isLast = i == len - 1;
            address recipient = isLast ? address(this) : router;
            uint256 least = isLast ? effectiveMinOut : 0;

            if (run.kind == KIND_V3) {
                calls[i] = abi.encodeCall(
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
            } else if (run.kind == KIND_UNISWAP_V2) {
                calls[i] = abi.encodeCall(ISwapRouter.swapExactTokensForTokens, (amount, least, run.path, recipient));
            } else if (run.kind == KIND_PULSEX_V1) {
                calls[i] = abi.encodeCall(ISwapRouter.swapExactTokensForTokensV1, (amount, least, run.path, recipient));
            } else {
                calls[i] = abi.encodeCall(ISwapRouter.swapExactTokensForTokensV2, (amount, least, run.path, recipient));
            }
        }
    }

    function _v3Endpoints(bytes calldata path) private pure returns (address first, address last) {
        uint256 endOffset = path.length - 20;
        assembly {
            first := shr(96, calldataload(path.offset))
            last := shr(96, calldataload(add(path.offset, endOffset)))
        }
    }

    function _safeTransfer(address token, address to, uint256 amount) private {
        (bool ok, bytes memory ret) = token.call(abi.encodeCall(IERC20.transfer, (to, amount)));
        if (!ok || (ret.length != 0 && !abi.decode(ret, (bool)))) revert TokenCallFailed();
    }

    function _safeTransferFrom(address token, address from, address to, uint256 amount) private {
        (bool ok, bytes memory ret) = token.call(abi.encodeCall(IERC20.transferFrom, (from, to, amount)));
        if (!ok || (ret.length != 0 && !abi.decode(ret, (bool)))) revert TokenCallFailed();
    }

    function _safeForceApprove(address token, address spender, uint256 amount) private {
        if (amount != 0) {
            (bool ok0, bytes memory ret0) = token.call(abi.encodeCall(IERC20.approve, (spender, 0)));
            if (!ok0 || (ret0.length != 0 && !abi.decode(ret0, (bool)))) revert TokenCallFailed();
        }
        (bool ok, bytes memory ret) = token.call(abi.encodeCall(IERC20.approve, (spender, amount)));
        if (!ok || (ret.length != 0 && !abi.decode(ret, (bool)))) revert TokenCallFailed();
    }

    function _safeTransferNative(address to, uint256 amount) private {
        (bool ok,) = to.call{value: amount}("");
        if (!ok) revert NativeTransferFailed();
    }

    /// @dev Overflow-safe `floor(a * b / denominator)`.
    function _mulDiv(uint256 x, uint256 y, uint256 denominator) private pure returns (uint256 result) {
        unchecked {
            uint256 prod0;
            uint256 prod1;
            assembly {
                let mm := mulmod(x, y, not(0))
                prod0 := mul(x, y)
                prod1 := sub(sub(mm, prod0), lt(mm, prod0))
            }
            if (prod1 == 0) {
                return prod0 / denominator;
            }
            require(denominator > prod1, "MulDivOverflow");
            uint256 remainder;
            assembly {
                remainder := mulmod(x, y, denominator)
                prod1 := sub(prod1, gt(remainder, prod0))
                prod0 := sub(prod0, remainder)
            }
            uint256 twos = denominator & (~denominator + 1);
            assembly {
                denominator := div(denominator, twos)
                prod0 := div(prod0, twos)
                twos := add(div(sub(0, twos), twos), 1)
            }
            prod0 |= prod1 * twos;
            uint256 inverse = (3 * denominator) ^ 2;
            inverse *= 2 - denominator * inverse;
            inverse *= 2 - denominator * inverse;
            inverse *= 2 - denominator * inverse;
            inverse *= 2 - denominator * inverse;
            inverse *= 2 - denominator * inverse;
            inverse *= 2 - denominator * inverse;
            result = prod0 * inverse;
        }
    }
}
