// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

import {ISwapRouter, TwapSwap} from "../src/TwapSwap.sol";

/// @notice Minimal Foundry cheatcode interface (zero external forge-std dependency).
interface Vm {
    function chainId(uint256 newChainId) external;
    function warp(uint256 newTimestamp) external;
    function roll(uint256 newHeight) external;
    function prank(address msgSender) external;
    function startPrank(address msgSender) external;
    function stopPrank() external;
    function deal(address account, uint256 newBalance) external;
    function etch(address target, bytes calldata newRuntimeBytecode) external;
    function expectRevert(bytes4 selector) external;
    function expectRevert(bytes calldata revertData) external;
    function assume(bool condition) external;
}

contract MockERC20 {
    string public name;
    mapping(address => uint256) public balanceOf;
    mapping(address => mapping(address => uint256)) public allowance;
    bool public nonBoolReturn;
    uint256 public feeBps;

    constructor(string memory _name) {
        name = _name;
    }

    function setNonBoolReturn(bool v) external {
        nonBoolReturn = v;
    }

    function setFeeBps(uint256 bps) external {
        feeBps = bps;
    }

    function mint(address to, uint256 amount) external {
        balanceOf[to] += amount;
    }

    function approve(address spender, uint256 amount) external returns (bool) {
        allowance[msg.sender][spender] = amount;
        if (nonBoolReturn) {
            assembly {
                return(0, 0)
            }
        }
        return true;
    }

    function transfer(address to, uint256 amount) external returns (bool) {
        require(balanceOf[msg.sender] >= amount, "bal");
        balanceOf[msg.sender] -= amount;
        uint256 net = amount - (amount * feeBps) / 10_000;
        balanceOf[to] += net;
        if (nonBoolReturn) {
            assembly {
                return(0, 0)
            }
        }
        return true;
    }

    function transferFrom(address from, address to, uint256 amount) external returns (bool) {
        require(allowance[from][msg.sender] >= amount, "allow");
        require(balanceOf[from] >= amount, "bal");
        allowance[from][msg.sender] -= amount;
        balanceOf[from] -= amount;
        uint256 net = amount - (amount * feeBps) / 10_000;
        balanceOf[to] += net;
        if (nonBoolReturn) {
            assembly {
                return(0, 0)
            }
        }
        return true;
    }
}

contract MockWETH is MockERC20 {
    constructor() MockERC20("WETH") {}

    function deposit() external payable {
        balanceOf[msg.sender] += msg.value;
    }

    function withdraw(uint256 amount) external {
        require(balanceOf[msg.sender] >= amount, "weth");
        balanceOf[msg.sender] -= amount;
        (bool ok,) = msg.sender.call{value: amount}("");
        require(ok, "eth");
    }
}

contract MockSwapRouter {
    /// @notice Exchange rate in basis points (10_000 = 1:1).
    uint256 public rateBps = 10_000;
    uint256 public lastKind;
    address public lastRecipient;

    function setRateBps(uint256 bps) external {
        rateBps = bps;
    }

    function multicall(uint256 deadline, bytes[] calldata data) external payable returns (bytes[] memory results) {
        require(block.timestamp <= deadline, "expired");
        results = new bytes[](data.length);
        for (uint256 i = 0; i < data.length; i++) {
            (bool ok, bytes memory ret) = address(this).delegatecall(data[i]);
            if (!ok) {
                assembly {
                    revert(add(ret, 32), mload(ret))
                }
            }
            results[i] = ret;
        }
    }

    function swapExactTokensForTokens(uint256 amountIn, uint256 amountOutMin, address[] calldata path, address to)
        external
        payable
        returns (uint256 amountOut)
    {
        lastKind = 0;
        return _doSwap(path[0], path[path.length - 1], amountIn, amountOutMin, to);
    }

    function swapExactTokensForTokensV1(uint256 amountIn, uint256 amountOutMin, address[] calldata path, address to)
        external
        payable
        returns (uint256 amountOut)
    {
        lastKind = 1;
        return _doSwap(path[0], path[path.length - 1], amountIn, amountOutMin, to);
    }

    function swapExactTokensForTokensV2(uint256 amountIn, uint256 amountOutMin, address[] calldata path, address to)
        external
        payable
        returns (uint256 amountOut)
    {
        lastKind = 2;
        return _doSwap(path[0], path[path.length - 1], amountIn, amountOutMin, to);
    }

    function exactInput(ISwapRouter.ExactInputParams calldata params) external payable returns (uint256 amountOut) {
        lastKind = 3;
        bytes calldata p = params.path;
        address tokenIn;
        address tokenOut;
        uint256 endOffset = p.length - 20;
        assembly {
            tokenIn := shr(96, calldataload(p.offset))
            tokenOut := shr(96, calldataload(add(p.offset, endOffset)))
        }
        return _doSwap(tokenIn, tokenOut, params.amountIn, params.amountOutMinimum, params.recipient);
    }

    function _doSwap(address tokenIn, address tokenOut, uint256 amountIn, uint256 minOut, address to)
        internal
        returns (uint256 amountOut)
    {
        lastRecipient = to;
        uint256 spend = amountIn == 0 ? MockERC20(tokenIn).balanceOf(address(this)) : amountIn;
        if (amountIn > 0) {
            (bool ok,) = tokenIn.call(abi.encodeWithSignature("transferFrom(address,address,uint256)", msg.sender, address(this), spend));
            require(ok, "tf");
        }
        amountOut = (spend * rateBps) / 10_000;
        require(amountOut >= minOut, "Too little received");
        MockERC20(tokenOut).mint(to, amountOut);
    }
}

contract TwapSwapTest {
    Vm private constant vm = Vm(address(uint160(uint256(keccak256("hevm cheat code")))));

    TwapSwap private twap;
    MockERC20 private com;
    MockERC20 private usdc;
    MockERC20 private mid;

    address private constant OWNER = address(0xA11CE);
    address private constant KEEPER = address(0xBEEF);
    address private constant ATTACKER = address(0xBAD);
    address private pulseX;
    address private nineMm;
    address private wpls;

    function setUp() public {
        vm.chainId(369);
        vm.warp(1_700_000_000);

        twap = new TwapSwap();
        pulseX = twap.PULSEX_ROUTER();
        nineMm = twap.NINE_MM_ROUTER();
        wpls = twap.PULSECHAIN_WPLS();
        com = new MockERC20("COM");
        usdc = new MockERC20("USDC");
        mid = new MockERC20("MID");

        // Etch canonical PulseChain WPLS, PulseX, and 9mm routers with mock implementations.
        MockWETH wplsImpl = new MockWETH();
        MockSwapRouter routerImpl = new MockSwapRouter();
        vm.etch(wpls, address(wplsImpl).code);
        vm.etch(pulseX, address(routerImpl).code);
        vm.etch(nineMm, address(routerImpl).code);
        MockSwapRouter(pulseX).setRateBps(10_000);
        MockSwapRouter(nineMm).setRateBps(10_000);

        com.mint(OWNER, 1_000_000 ether);
        vm.deal(OWNER, 100 ether);
    }

    function _v2Runs(uint8 kind, address a, address b) internal pure returns (TwapSwap.HopRun[] memory runs) {
        runs = new TwapSwap.HopRun[](1);
        address[] memory path = new address[](2);
        path[0] = a;
        path[1] = b;
        runs[0] = TwapSwap.HopRun({kind: kind, path: path, v3Path: ""});
    }

    function testErc20TwapLifecycleOnPulseChain() public {
        vm.startPrank(OWNER);
        com.approve(address(twap), 1_000 ether);
        uint256 id = twap.createOrder{value: 1 ether}(
            address(com), address(usdc), 1_000 ether, 400 ether, 300, 350 ether, KEEPER
        );
        vm.stopPrank();

        // Gas stipend forwarded to keeper; tokens stay in OWNER wallet (non-custodial).
        require(KEEPER.balance == 1 ether, "keeper gas");
        require(com.balanceOf(OWNER) == 1_000_000 ether, "owner keeps tokens");
        require(com.balanceOf(address(twap)) == 0, "zero escrow");

        TwapSwap.Order memory order = twap.getOrder(id);
        require(order.totalChunks == 3, "3 chunks (400, 400, 200)");
        require(order.active, "active");

        TwapSwap.HopRun[] memory runs = _v2Runs(twap.KIND_PULSEX_V2(), address(com), address(usdc));

        // Chunk 1 executes immediately (lastExecutedAt == 0).
        vm.prank(KEEPER);
        uint256 out1 = twap.executeChunk(id, pulseX, runs, 390 ether);
        require(out1 == 400 ether, "out1");
        require(usdc.balanceOf(OWNER) == 400 ether, "owner usdc 1");
        require(com.allowance(address(twap), pulseX) == 0, "approval reset");

        // Trying again before minInterval reverts with IntervalNotElapsed (on a later block).
        vm.roll(block.number + 1);
        vm.warp(block.timestamp + 299);
        vm.prank(KEEPER);
        vm.expectRevert(abi.encodeWithSelector(TwapSwap.IntervalNotElapsed.selector, block.timestamp + 1));
        twap.executeChunk(id, pulseX, runs, 390 ether);

        // Chunk 2 after interval passes.
        vm.roll(block.number + 1);
        vm.warp(block.timestamp + 1);
        vm.prank(KEEPER);
        uint256 out2 = twap.executeChunk(id, pulseX, runs, 390 ether);
        require(out2 == 400 ether, "out2");

        // Chunk 3 (partial remainder: 200 ether; prorated floor = 175 ether).
        vm.roll(block.number + 1);
        vm.warp(block.timestamp + 300);
        vm.prank(KEEPER);
        uint256 out3 = twap.executeChunk(id, pulseX, runs, 190 ether);
        require(out3 == 200 ether, "out3");

        order = twap.getOrder(id);
        require(!order.active && order.remaining == 0 && order.filledChunks == 3, "finished");
        require(order.totalReceived == 1_000 ether, "total received");
        require(usdc.balanceOf(OWNER) == 1_000 ether, "final owner usdc");

        // Executing again after completion reverts.
        vm.warp(block.timestamp + 300);
        vm.prank(KEEPER);
        vm.expectRevert(TwapSwap.OrderNotActive.selector);
        twap.executeChunk(id, pulseX, runs, 1);
    }

    function testCompromisedKeeperCannotBypassFloorOrRouterOrOwner() public {
        vm.startPrank(OWNER);
        com.approve(address(twap), 1_000 ether);
        uint256 id = twap.createOrder(
            address(com), address(usdc), 1_000 ether, 500 ether, 60, 450 ether, KEEPER
        );
        vm.stopPrank();

        TwapSwap.HopRun[] memory runs = _v2Runs(twap.KIND_PULSEX_V2(), address(com), address(usdc));

        // Attacker cannot execute.
        vm.prank(ATTACKER);
        vm.expectRevert(TwapSwap.Unauthorized.selector);
        twap.executeChunk(id, pulseX, runs, 450 ether);

        // Keeper cannot use an unwhitelisted router.
        vm.prank(KEEPER);
        vm.expectRevert(TwapSwap.RouterNotAllowed.selector);
        twap.executeChunk(id, ATTACKER, runs, 450 ether);

        // Keeper cannot pass wrong tokenOut route (trying to swap COM -> MID instead of USDC).
        TwapSwap.HopRun[] memory badRuns = _v2Runs(twap.KIND_PULSEX_V2(), address(com), address(mid));
        vm.prank(KEEPER);
        vm.expectRevert(TwapSwap.InvalidRoute.selector);
        twap.executeChunk(id, pulseX, badRuns, 450 ether);

        // Even if compromised keeper passes minOut = 1 while pool rate dumps to 80% (400 < 450 floor), contract reverts!
        MockSwapRouter(pulseX).setRateBps(8_000);
        vm.prank(KEEPER);
        // Router reverts "Too little received" because effectiveMinOut = max(1, 450 ether) = 450 ether.
        vm.expectRevert(bytes("Too little received"));
        twap.executeChunk(id, pulseX, runs, 1);
    }

    function testNativeInputWrapAndCancelRefund() public {
        vm.prank(OWNER);
        uint256 id = twap.createOrder{value: 10.5 ether}(
            address(0), address(usdc), 10 ether, 4 ether, 60, 3 ether, KEEPER
        );
        require(KEEPER.balance == 0.5 ether, "stipend");

        TwapSwap.HopRun[] memory runs = _v2Runs(twap.KIND_PULSEX_V1(), wpls, address(usdc));
        vm.prank(KEEPER);
        uint256 out1 = twap.executeChunk(id, pulseX, runs, 3.5 ether);
        require(out1 == 4 ether, "out1");

        uint256 ownerNativeBefore = OWNER.balance;
        vm.prank(OWNER);
        twap.cancelOrder(id);
        // Remaining 6 ether unwrapped and refunded to OWNER.
        require(OWNER.balance == ownerNativeBefore + 6 ether, "refunded native");
        require(!twap.getOrder(id).active, "cancelled");
    }

    function testNativeOutputUnwrapDelivery() public {
        vm.startPrank(OWNER);
        com.approve(address(twap), 100 ether);
        uint256 id = twap.createOrder(
            address(com), address(0), 100 ether, 100 ether, 60, 90 ether, KEEPER
        );
        vm.stopPrank();

        // Fund WPLS contract with native balance so mock withdraw succeeds.
        vm.deal(wpls, 1_000 ether);

        TwapSwap.HopRun[] memory runs = _v2Runs(twap.KIND_PULSEX_V2(), address(com), wpls);
        uint256 ownerNativeBefore = OWNER.balance;
        vm.prank(KEEPER);
        uint256 out = twap.executeChunk(id, pulseX, runs, 95 ether);
        require(out == 100 ether, "out");
        require(OWNER.balance == ownerNativeBefore + 100 ether, "native delivered");
    }

    function testMultiRunMixedV2AndV3On9mmAndEthereumUniswap() public {
        // Multi-run on 9mm (V2 COM -> MID, then V3 MID -> USDC).
        vm.startPrank(OWNER);
        com.approve(address(twap), 200 ether);
        uint256 id = twap.createOrder(
            address(com), address(usdc), 200 ether, 200 ether, 60, 150 ether, KEEPER
        );
        vm.stopPrank();

        TwapSwap.HopRun[] memory runs = new TwapSwap.HopRun[](2);
        address[] memory v2Path = new address[](2);
        v2Path[0] = address(com);
        v2Path[1] = address(mid);
        runs[0] = TwapSwap.HopRun({kind: twap.KIND_UNISWAP_V2(), path: v2Path, v3Path: ""});
        runs[1] = TwapSwap.HopRun({
            kind: twap.KIND_V3(),
            path: new address[](0),
            v3Path: abi.encodePacked(address(mid), uint24(3000), address(usdc))
        });

        vm.prank(KEEPER);
        uint256 out = twap.executeChunk(id, nineMm, runs, 190 ether);
        require(out == 200 ether, "mixed route out");

        // Switch to Ethereum mainnet (chainId = 1) and verify Uniswap SwapRouter02 works identically.
        vm.chainId(1);
        MockWETH wethImpl = new MockWETH();
        MockSwapRouter uniImpl = new MockSwapRouter();
        vm.etch(twap.ETHEREUM_WETH(), address(wethImpl).code);
        vm.etch(twap.UNISWAP_ROUTER(), address(uniImpl).code);
        MockSwapRouter(twap.UNISWAP_ROUTER()).setRateBps(10_000);

        require(twap.weth() == twap.ETHEREUM_WETH(), "eth weth");
        require(twap.isAllowedRouter(twap.UNISWAP_ROUTER()), "uni allowed");
        require(!twap.isAllowedRouter(pulseX), "pulsex disallowed on eth");
    }

    function testNonBoolErc20AndKeeperRotation() public {
        com.setNonBoolReturn(true);
        usdc.setNonBoolReturn(true);

        vm.startPrank(OWNER);
        (bool ok,) = address(com).call(abi.encodeWithSignature("approve(address,uint256)", address(twap), 100 ether));
        require(ok, "approve");
        uint256 id = twap.createOrder(
            address(com), address(usdc), 100 ether, 50 ether, 60, 40 ether, KEEPER
        );
        address newKeeper = address(0xCAFE);
        twap.setKeeper{value: 0.25 ether}(id, newKeeper);
        vm.stopPrank();

        require(newKeeper.balance == 0.25 ether, "new keeper stipend");
        require(twap.getOrder(id).keeper == newKeeper, "keeper rotated");

        TwapSwap.HopRun[] memory runs = _v2Runs(twap.KIND_PULSEX_V2(), address(com), address(usdc));
        vm.prank(KEEPER);
        vm.expectRevert(TwapSwap.Unauthorized.selector);
        twap.executeChunk(id, pulseX, runs, 45 ether);

        vm.prank(newKeeper);
        uint256 out = twap.executeChunk(id, pulseX, runs, 45 ether);
        require(out == 50 ether, "new keeper executed");
    }

    function testEveryBlockExecutionRejectsSameBlockAndRunsNextBlock() public {
        vm.startPrank(OWNER);
        com.approve(address(twap), 300 ether);
        uint256 id = twap.createOrder(
            address(com), address(usdc), 300 ether, 100 ether, 0, 90 ether, KEEPER
        );
        vm.stopPrank();

        TwapSwap.HopRun[] memory runs = _v2Runs(twap.KIND_PULSEX_V2(), address(com), address(usdc));

        // Chunk 1 runs in current block.
        vm.prank(KEEPER);
        uint256 out1 = twap.executeChunk(id, pulseX, runs, 95 ether);
        require(out1 == 100 ether, "out1");

        // Second execution in the exact same block reverts with SameBlock().
        vm.prank(KEEPER);
        vm.expectRevert(TwapSwap.SameBlock.selector);
        twap.executeChunk(id, pulseX, runs, 95 ether);

        // Next block executes immediately even with 0s minInterval.
        vm.roll(block.number + 1);
        vm.prank(KEEPER);
        uint256 out2 = twap.executeChunk(id, pulseX, runs, 95 ether);
        require(out2 == 100 ether, "out2");

        // Third chunk on the next block completes the order.
        vm.roll(block.number + 1);
        vm.prank(KEEPER);
        uint256 out3 = twap.executeChunk(id, pulseX, runs, 95 ether);
        require(out3 == 100 ether, "out3");
        require(!twap.getOrder(id).active && twap.getOrder(id).filledChunks == 3, "completed");
    }

    function testFuzzChunkAccounting(uint96 total, uint96 chunk, uint32 interval) public {
        vm.assume(total > 0 && chunk > 0 && chunk <= total);
        uint256 expectedChunks = ((uint256(total) - 1) / uint256(chunk)) + 1;
        vm.assume(expectedChunks <= 20);
        interval = uint32(uint256(interval) % 3600);

        com.mint(OWNER, total);
        vm.startPrank(OWNER);
        com.approve(address(twap), total);
        uint256 id = twap.createOrder(
            address(com), address(usdc), total, chunk, interval, 0, KEEPER
        );
        vm.stopPrank();

        TwapSwap.HopRun[] memory runs = _v2Runs(twap.KIND_PULSEX_V2(), address(com), address(usdc));
        uint256 sumOut = 0;
        for (uint256 i = 0; i < expectedChunks; i++) {
            if (i > 0) {
                vm.roll(block.number + 1);
                vm.warp(block.timestamp + interval);
            }
            vm.prank(KEEPER);
            sumOut += twap.executeChunk(id, pulseX, runs, 1);
        }

        TwapSwap.Order memory order = twap.getOrder(id);
        require(!order.active && order.remaining == 0, "fully consumed");
        require(order.filledChunks == expectedChunks, "filled count");
        require(sumOut == total, "exact sum");
    }
}
