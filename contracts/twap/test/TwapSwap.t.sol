// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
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
    function expectRevert() external;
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
        uint256 net = amount - (amount * feeBps) / 10_000;
        balanceOf[to] += net;
    }

    function mintExact(address to, uint256 amount) external {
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

    function transferFrom(address from, address to, uint256 amount) external virtual returns (bool) {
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

contract ReentrantERC20 is MockERC20 {
    address public attackTarget;
    bytes public attackCalldata;
    bool public attackArmed;
    bool public lastAttackSucceeded;
    bytes public lastAttackRevert;

    constructor() MockERC20("REENT") {}

    function armAttack(address target, bytes calldata data) external {
        attackTarget = target;
        attackCalldata = data;
        attackArmed = true;
        lastAttackSucceeded = false;
        lastAttackRevert = "";
    }

    function transferFrom(address from, address to, uint256 amount) external override returns (bool) {
        require(allowance[from][msg.sender] >= amount, "allow");
        require(balanceOf[from] >= amount, "bal");
        allowance[from][msg.sender] -= amount;
        balanceOf[from] -= amount;
        balanceOf[to] += amount;

        if (attackArmed) {
            attackArmed = false;
            (bool ok, bytes memory ret) = attackTarget.call(attackCalldata);
            lastAttackSucceeded = ok;
            lastAttackRevert = ret;
        }
        return true;
    }
}

contract RejectingOwner {
    function createNativeOrder(
        TwapSwap twap,
        address tokenOut,
        uint256 totalAmount,
        uint256 chunkSize,
        uint32 minInterval,
        uint256 minOutPerChunk,
        address keeper
    ) external payable returns (uint256) {
        return twap.createOrder{value: msg.value}(
            address(0), tokenOut, totalAmount, chunkSize, minInterval, minOutPerChunk, keeper
        );
    }

    function cancel(TwapSwap twap, uint256 id) external {
        twap.cancelOrder(id);
    }

    function cancelTo(TwapSwap twap, uint256 id, address recipient) external {
        twap.cancelOrderTo(id, recipient);
    }

    receive() external payable {
        revert("no native");
    }
}

contract ReentrantCancelOwner {
    TwapSwap public twap;
    uint256 public orderId;
    bool public armed;
    bool public reenterSucceeded;
    bytes public reenterRevert;

    constructor(TwapSwap _twap) {
        twap = _twap;
    }

    function open(address tokenOut, uint256 amount, address keeper) external payable returns (uint256) {
        orderId = twap.createOrder{value: msg.value}(address(0), tokenOut, amount, amount, 60, 1, keeper);
        return orderId;
    }

    function cancelWithReentry() external {
        armed = true;
        twap.cancelOrder(orderId);
    }

    receive() external payable {
        if (armed) {
            armed = false;
            (bool ok, bytes memory ret) = address(twap).call(abi.encodeCall(TwapSwap.cancelOrder, (orderId)));
            reenterSucceeded = ok;
            reenterRevert = ret;
        }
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
    /// @notice Fraction of input consumed in basis points (10_000 = 100%, < 10_000 simulates partial fill dust).
    uint256 public spendBps = 10_000;
    uint256 public lastKind;
    address public lastRecipient;
    uint256 public sweepCalls;
    address public lastSweptToken;
    uint256 public lastSweptAmount;

    function setRateBps(uint256 bps) external {
        rateBps = bps;
    }

    function setSpendBps(uint256 bps) external {
        spendBps = bps;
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

    function sweepToken(address token, uint256 amountMinimum, address recipient) external payable {
        sweepCalls += 1;
        lastSweptToken = token;
        uint256 bal = MockERC20(token).balanceOf(address(this));
        require(bal >= amountMinimum, "sweep");
        lastSweptAmount = bal;
        if (bal > 0) {
            MockERC20(token).transfer(recipient, bal);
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
        uint256 available = amountIn == 0 ? MockERC20(tokenIn).balanceOf(address(this)) : amountIn;
        uint256 spend = (available * spendBps) / 10_000;
        if (amountIn > 0) {
            (bool ok,) = tokenIn.call(
                abi.encodeWithSignature("transferFrom(address,address,uint256)", msg.sender, address(this), spend)
            );
            require(ok, "tf");
        } else {
            // Burn spent intermediate tokens held by router (leave unspent dust for sweepToken).
            if (spend > 0) {
                MockERC20(tokenIn).transfer(address(0xdead), spend);
            }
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
    address private constant BOB = address(0xB0B);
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
        MockSwapRouter(pulseX).setSpendBps(10_000);
        MockSwapRouter(nineMm).setRateBps(10_000);
        MockSwapRouter(nineMm).setSpendBps(10_000);

        com.mintExact(OWNER, 1_000_000 ether);
        com.mintExact(BOB, 1_000_000 ether);
        vm.deal(OWNER, 100 ether);
        vm.deal(BOB, 100 ether);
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

        // Chunk 1 executes immediately (lastExecutedAt == 0), delivering directly to OWNER.
        vm.prank(KEEPER);
        uint256 out1 = twap.executeChunk(id, pulseX, runs, 390 ether);
        require(out1 == 400 ether, "out1");
        require(MockSwapRouter(pulseX).lastRecipient() == OWNER, "direct to owner");
        require(usdc.balanceOf(OWNER) == 400 ether, "owner usdc 1");
        require(usdc.balanceOf(address(twap)) == 0, "twap holds zero out");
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
        vm.expectRevert(bytes("Too little received"));
        twap.executeChunk(id, pulseX, runs, 1);
    }

    function testCreateOrderRejectsZeroFloorAndBadInputs() public {
        vm.startPrank(OWNER);
        com.approve(address(twap), 1_000 ether);

        // Mandatory non-zero on-chain catastrophe floor.
        vm.expectRevert(TwapSwap.ZeroMinOut.selector);
        twap.createOrder(address(com), address(usdc), 1_000 ether, 500 ether, 60, 0, KEEPER);

        // Token cannot be TwapSwap itself.
        vm.expectRevert(TwapSwap.InvalidTokens.selector);
        twap.createOrder(address(twap), address(usdc), 1_000 ether, 500 ether, 60, 1, KEEPER);
        vm.expectRevert(TwapSwap.InvalidTokens.selector);
        twap.createOrder(address(com), address(twap), 1_000 ether, 500 ether, 60, 1, KEEPER);

        // EOA address with no code rejected.
        vm.expectRevert(TwapSwap.InvalidTokens.selector);
        twap.createOrder(ATTACKER, address(usdc), 1_000 ether, 500 ether, 60, 1, KEEPER);

        // Native <-> wrapped pair rejected.
        vm.expectRevert(TwapSwap.InvalidTokens.selector);
        twap.createOrder{value: 1 ether}(address(0), wpls, 1 ether, 1 ether, 60, 1, KEEPER);

        // Invalid keeper.
        vm.expectRevert(TwapSwap.InvalidKeeper.selector);
        twap.createOrder(address(com), address(usdc), 1_000 ether, 500 ether, 60, 1, address(0));
        vm.expectRevert(TwapSwap.InvalidKeeper.selector);
        twap.createOrder(address(com), address(usdc), 1_000 ether, 500 ether, 60, 1, address(twap));

        // Too many chunks (> 500).
        vm.expectRevert(TwapSwap.TooManyChunks.selector);
        twap.createOrder(address(com), address(usdc), 501, 1, 60, 1, KEEPER);

        // Interval > 7 days.
        vm.expectRevert(TwapSwap.InvalidInterval.selector);
        twap.createOrder(address(com), address(usdc), 100 ether, 50 ether, uint32(7 days + 1), 1, KEEPER);

        // Insufficient msg.value for native input.
        vm.expectRevert(TwapSwap.InsufficientMsgValue.selector);
        twap.createOrder{value: 0.5 ether}(address(0), address(usdc), 1 ether, 1 ether, 60, 1, KEEPER);
        vm.stopPrank();

        // Unsupported chain.
        vm.chainId(999);
        vm.prank(OWNER);
        vm.expectRevert(TwapSwap.UnsupportedChain.selector);
        twap.createOrder(address(com), address(usdc), 100 ether, 50 ether, 60, 1, KEEPER);
    }

    function testReentrancyAndReadOnlyReentrancyBlocked() public {
        ReentrantERC20 evil = new ReentrantERC20();
        evil.mintExact(OWNER, 1_000 ether);

        vm.startPrank(OWNER);
        evil.approve(address(twap), 1_000 ether);
        uint256 id = twap.createOrder(address(evil), address(usdc), 1_000 ether, 250 ether, 0, 100 ether, KEEPER);
        vm.stopPrank();

        TwapSwap.HopRun[] memory runs = _v2Runs(twap.KIND_PULSEX_V2(), address(evil), address(usdc));

        // 1. State-mutating reentrancy into executeChunk blocked by OZ ReentrancyGuard.
        evil.armAttack(address(twap), abi.encodeCall(TwapSwap.executeChunk, (id, pulseX, runs, 100 ether)));
        vm.prank(KEEPER);
        twap.executeChunk(id, pulseX, runs, 100 ether);
        require(!evil.lastAttackSucceeded(), "state reentrancy must fail");
        require(
            bytes4(evil.lastAttackRevert()) == ReentrancyGuard.ReentrancyGuardReentrantCall.selector,
            "expected ReentrancyGuardReentrantCall"
        );

        // 2. Read-only reentrancy into getOrder blocked by OZ nonReentrantView.
        vm.roll(block.number + 1);
        evil.armAttack(address(twap), abi.encodeCall(TwapSwap.getOrder, (id)));
        vm.prank(KEEPER);
        twap.executeChunk(id, pulseX, runs, 100 ether);
        require(!evil.lastAttackSucceeded(), "readonly reentrancy must fail");
        require(
            bytes4(evil.lastAttackRevert()) == ReentrancyGuard.ReentrancyGuardReentrantCall.selector,
            "expected nonReentrantView revert"
        );
    }

    function testNativeReentrancyBlockedOnCancel() public {
        // Bob deposits 10 ether into a separate native order so TwapSwap holds extra native funds to tempt reentrancy.
        vm.prank(BOB);
        twap.createOrder{value: 10 ether}(address(0), address(usdc), 10 ether, 5 ether, 60, 1, KEEPER);

        ReentrantCancelOwner evilOwner = new ReentrantCancelOwner(twap);
        evilOwner.open{value: 5 ether}(address(usdc), 5 ether, KEEPER);
        require(twap.totalEscrowedWrapped() == 15 ether, "escrow tracked");

        evilOwner.cancelWithReentry();
        require(!evilOwner.reenterSucceeded(), "cancel reentry must fail");
        require(
            bytes4(evilOwner.reenterRevert()) == ReentrancyGuard.ReentrancyGuardReentrantCall.selector,
            "reentrancy selector"
        );
        require(twap.totalEscrowedWrapped() == 10 ether, "bob escrow untouched");
        require(MockWETH(wpls).balanceOf(address(twap)) == 10 ether, "exact wpls balance");
        require(address(evilOwner).balance == 5 ether, "single refund only");
    }

    function testFeeOnTransferInputAndOutputNoDoubleTax() public {
        com.setFeeBps(200); // 2% fee on transfer
        usdc.setFeeBps(500); // 5% fee on transfer/mint

        vm.startPrank(OWNER);
        com.approve(address(twap), 1_000 ether);
        uint256 id = twap.createOrder(address(com), address(usdc), 1_000 ether, 500 ether, 60, 400 ether, KEEPER);
        vm.stopPrank();

        TwapSwap.HopRun[] memory runs = _v2Runs(twap.KIND_PULSEX_V2(), address(com), address(usdc));
        vm.prank(KEEPER);
        uint256 out = twap.executeChunk(id, pulseX, runs, 400 ether);

        // Input: 500 pulled -> 490 arrives at TwapSwap (-2%), router pulls 490 -> outputs 490 * 0.95 = 465.5 DIRECTLY to OWNER.
        // Because delivery is direct-to-owner, USDC is NOT taxed a second time!
        uint256 expected = (490 ether * 9_500) / 10_000;
        require(out == expected, "single FoT tax on output");
        require(usdc.balanceOf(OWNER) == expected, "owner received exact net");
        require(usdc.balanceOf(address(twap)) == 0, "twap holds zero out");

        // If minOut is higher than net post-fee amount, InsufficientOutput reverts!
        vm.roll(block.number + 1);
        vm.warp(block.timestamp + 60);
        vm.prank(KEEPER);
        vm.expectRevert(abi.encodeWithSelector(TwapSwap.InsufficientOutput.selector, expected, 480 ether));
        twap.executeChunk(id, pulseX, runs, 480 ether);
    }

    function testPartialV3FillRefundsNativeAndErc20DustAndSweepsIntermediate() public {
        // Simulate 90% partial consumption (10% dust left unspent).
        MockSwapRouter(nineMm).setSpendBps(9_000);

        // 1. Multi-run V2 (COM -> MID) -> V3 (MID -> USDC) with unspent COM dust AND unspent MID intermediate.
        vm.startPrank(OWNER);
        com.approve(address(twap), 100 ether);
        uint256 ercId = twap.createOrder(address(com), address(usdc), 100 ether, 100 ether, 60, 50 ether, KEEPER);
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

        uint256 comBefore = com.balanceOf(OWNER);
        vm.prank(KEEPER);
        uint256 out = twap.executeChunk(ercId, nineMm, runs, 50 ether);
        // 100 COM pulled -> 90 COM spent -> 10 COM refunded to OWNER!
        require(com.balanceOf(OWNER) == comBefore - 90 ether, "erc20 dust refunded");
        require(com.balanceOf(address(twap)) == 0, "twap holds zero com dust");
        // 90 MID produced -> 81 MID spent on V3 -> 9 MID swept back from router to OWNER!
        require(out == 81 ether, "v3 partial out");
        require(MockSwapRouter(nineMm).sweepCalls() == 1, "sweepToken called");
        require(MockSwapRouter(nineMm).lastSweptToken() == address(mid), "swept mid token");
        require(mid.balanceOf(OWNER) == 9 ether, "owner received swept intermediate");
        require(mid.balanceOf(nineMm) == 0, "router holds zero intermediate dust");

        // 2. Native input partial V3 fill: unspent WPLS dust is unwrapped and refunded to OWNER (never trapped!).
        vm.prank(OWNER);
        uint256 natId = twap.createOrder{value: 10 ether}(
            address(0), address(usdc), 10 ether, 10 ether, 60, 5 ether, KEEPER
        );
        TwapSwap.HopRun[] memory v3Runs = new TwapSwap.HopRun[](1);
        v3Runs[0] = TwapSwap.HopRun({
            kind: twap.KIND_V3(),
            path: new address[](0),
            v3Path: abi.encodePacked(wpls, uint24(3000), address(usdc))
        });

        uint256 ownerPlsBefore = OWNER.balance;
        vm.prank(KEEPER);
        uint256 natOut = twap.executeChunk(natId, nineMm, v3Runs, 5 ether);
        require(natOut == 9 ether, "90% native filled");
        require(OWNER.balance == ownerPlsBefore + 1 ether, "10% native dust refunded");
        require(twap.totalEscrowedWrapped() == 0, "escrow zero");
        require(MockWETH(wpls).balanceOf(address(twap)) == 0, "zero trapped wpls");
    }

    function testSmartWalletCancelOrderToFallback() public {
        RejectingOwner smartOwner = new RejectingOwner();
        vm.deal(address(smartOwner), 10 ether);
        uint256 id = smartOwner.createNativeOrder{value: 4 ether}(twap, address(usdc), 4 ether, 2 ether, 60, 1, KEEPER);

        // Plain cancelOrder reverts because smartOwner rejects native ETH/PLS (OZ Address.sendValue bubbles revert).
        vm.expectRevert(bytes("no native"));
        smartOwner.cancel(twap, id);

        // Non-owner cannot call cancelOrderTo.
        vm.prank(ATTACKER);
        vm.expectRevert(TwapSwap.Unauthorized.selector);
        twap.cancelOrderTo(id, ATTACKER);

        // Invalid recipient rejected.
        vm.expectRevert(TwapSwap.InvalidRecipient.selector);
        smartOwner.cancelTo(twap, id, address(0));
        vm.expectRevert(TwapSwap.InvalidRecipient.selector);
        smartOwner.cancelTo(twap, id, address(twap));

        // Smart-contract owner rescues escrowed native funds to a designated EOA recipient.
        uint256 bobBefore = BOB.balance;
        smartOwner.cancelTo(twap, id, BOB);
        require(BOB.balance == bobBefore + 4 ether, "rescued to recipient");
        require(twap.totalEscrowedWrapped() == 0, "escrow cleared");
        require(!twap.getOrder(id).active, "order cancelled");
    }

    function testMultiOrderNativeEscrowIsolation() public {
        // Alice creates native order (10 PLS), Bob creates native order (6 PLS), Bob also creates WPLS ERC-20 order (3 WPLS).
        vm.prank(OWNER);
        uint256 aliceId = twap.createOrder{value: 10 ether}(
            address(0), address(usdc), 10 ether, 5 ether, 60, 4 ether, KEEPER
        );
        vm.prank(BOB);
        uint256 bobNativeId = twap.createOrder{value: 6 ether}(
            address(0), address(usdc), 6 ether, 3 ether, 60, 2 ether, KEEPER
        );

        vm.startPrank(BOB);
        MockWETH(wpls).deposit{value: 3 ether}();
        MockWETH(wpls).approve(address(twap), 3 ether);
        uint256 bobWplsId = twap.createOrder(wpls, address(usdc), 3 ether, 3 ether, 60, 2 ether, KEEPER);
        vm.stopPrank();

        require(twap.totalEscrowedWrapped() == 16 ether, "16 PLS escrowed");
        require(MockWETH(wpls).balanceOf(address(twap)) == 16 ether, "exact balance");

        TwapSwap.HopRun[] memory runs = _v2Runs(twap.KIND_PULSEX_V2(), wpls, address(usdc));

        // Execute Bob's WPLS ERC-20 order: must not touch Alice or Bob's native escrow!
        vm.prank(KEEPER);
        twap.executeChunk(bobWplsId, pulseX, runs, 3 ether);
        require(twap.totalEscrowedWrapped() == 16 ether, "escrow unchanged");
        require(MockWETH(wpls).balanceOf(address(twap)) == 16 ether, "balance unchanged");

        // Execute 1 chunk of Alice (5 PLS) and cancel Bob's native order (6 PLS).
        vm.prank(KEEPER);
        twap.executeChunk(aliceId, pulseX, runs, 5 ether);
        vm.prank(BOB);
        twap.cancelOrder(bobNativeId);

        require(twap.totalEscrowedWrapped() == 5 ether, "only Alice remaining 5 PLS");
        require(MockWETH(wpls).balanceOf(address(twap)) == 5 ether, "exact Alice escrow");
    }

    function testProratedFloorRoundsUpOnFinalPartialChunk() public {
        // total = 10, chunkSize = 7 -> chunk 1 = 7, chunk 2 = 3.
        // minOutPerChunk = 10 -> chunk 2 prorated floor = ceil(10 * 3 / 7) = ceil(4.285...) = 5 (NOT 4!).
        vm.startPrank(OWNER);
        com.approve(address(twap), 10);
        uint256 id = twap.createOrder(address(com), address(usdc), 10, 7, 0, 10, KEEPER);
        vm.stopPrank();

        // Set rate to 150% for chunk 1 (7 * 1.5 = 10 >= 10), then 133% for chunk 2 (3 * 1.33 = 3 < 5 and even 4 < 5!).
        TwapSwap.HopRun[] memory runs = _v2Runs(twap.KIND_PULSEX_V2(), address(com), address(usdc));
        MockSwapRouter(pulseX).setRateBps(15_000);
        vm.prank(KEEPER);
        twap.executeChunk(id, pulseX, runs, 1);

        // Rate produces 4 output for 3 input (floor down would have accepted 4, ceil requires 5!).
        vm.roll(block.number + 1);
        MockSwapRouter(pulseX).setRateBps(13_400); // floor(3 * 13400 / 10000) = 4
        vm.prank(KEEPER);
        vm.expectRevert(bytes("Too little received"));
        twap.executeChunk(id, pulseX, runs, 1);

        // Rate producing 5 succeeds.
        MockSwapRouter(pulseX).setRateBps(17_000); // floor(3 * 17000 / 10000) = 5
        vm.prank(KEEPER);
        uint256 out2 = twap.executeChunk(id, pulseX, runs, 1);
        require(out2 == 5, "ceil floor enforced");
    }

    function testMalformedV2AndV3PathsRejected() public {
        vm.startPrank(OWNER);
        com.approve(address(twap), 100 ether);
        uint256 id = twap.createOrder(address(com), address(usdc), 100 ether, 100 ether, 60, 1, KEEPER);
        vm.stopPrank();

        // 1. V2 path with address(0) in middle.
        TwapSwap.HopRun[] memory runs = new TwapSwap.HopRun[](1);
        address[] memory zeroMid = new address[](3);
        zeroMid[0] = address(com);
        zeroMid[1] = address(0);
        zeroMid[2] = address(usdc);
        runs[0] = TwapSwap.HopRun({kind: twap.KIND_PULSEX_V2(), path: zeroMid, v3Path: ""});
        vm.prank(KEEPER);
        vm.expectRevert(TwapSwap.InvalidRoute.selector);
        twap.executeChunk(id, pulseX, runs, 1);

        // 2. V2 path with consecutive duplicate tokens [COM, COM, USDC].
        address[] memory dup = new address[](3);
        dup[0] = address(com);
        dup[1] = address(com);
        dup[2] = address(usdc);
        runs[0] = TwapSwap.HopRun({kind: twap.KIND_PULSEX_V2(), path: dup, v3Path: ""});
        vm.prank(KEEPER);
        vm.expectRevert(TwapSwap.InvalidRoute.selector);
        twap.executeChunk(id, pulseX, runs, 1);

        // 3. KIND_V3 rejected on PulseX router (PulseX doesn't expose exactInput).
        runs[0] = TwapSwap.HopRun({
            kind: twap.KIND_V3(),
            path: new address[](0),
            v3Path: abi.encodePacked(address(com), uint24(3000), address(usdc))
        });
        vm.prank(KEEPER);
        vm.expectRevert(TwapSwap.InvalidRoute.selector);
        twap.executeChunk(id, pulseX, runs, 1);

        // 4. V3 path with zero fee tier rejected on 9mm.
        runs[0] = TwapSwap.HopRun({
            kind: twap.KIND_V3(),
            path: new address[](0),
            v3Path: abi.encodePacked(address(com), uint24(0), address(usdc))
        });
        vm.prank(KEEPER);
        vm.expectRevert(TwapSwap.InvalidRoute.selector);
        twap.executeChunk(id, nineMm, runs, 1);

        // 5. V3 path with duplicate hop tokens rejected.
        runs[0] = TwapSwap.HopRun({
            kind: twap.KIND_V3(),
            path: new address[](0),
            v3Path: abi.encodePacked(address(com), uint24(3000), address(com), uint24(3000), address(usdc))
        });
        vm.prank(KEEPER);
        vm.expectRevert(TwapSwap.InvalidRoute.selector);
        twap.executeChunk(id, nineMm, runs, 1);
    }

    function testPaginationViewsAndReceiveGuard() public {
        vm.startPrank(OWNER);
        com.approve(address(twap), 500 ether);
        for (uint256 i = 0; i < 5; i++) {
            twap.createOrder(address(com), address(usdc), 100 ether, 50 ether, 60, 1, KEEPER);
        }
        vm.stopPrank();

        require(twap.getOwnerOrderCount(OWNER) == 5, "count 5");
        uint256[] memory page = twap.getOwnerOrdersSlice(OWNER, 1, 2);
        require(page.length == 2 && page[0] == 2 && page[1] == 3, "page [2,3]");
        uint256[] memory tail = twap.getOwnerOrdersSlice(OWNER, 4, 10);
        require(tail.length == 1 && tail[0] == 5, "tail [5]");
        uint256[] memory empty = twap.getOwnerOrdersSlice(OWNER, 5, 10);
        require(empty.length == 0, "oob empty");

        // Direct ETH/PLS send from non-WETH address reverts UnauthorizedNativeDeposit.
        vm.prank(OWNER);
        (bool ok, bytes memory ret) = address(twap).call{value: 1 ether}("");
        require(!ok && bytes4(ret) == TwapSwap.UnauthorizedNativeDeposit.selector, "reject direct eth");
    }

    function testNativeInputWrapAndCancelRefund() public {
        vm.prank(OWNER);
        uint256 id = twap.createOrder{value: 10.5 ether}(
            address(0), address(usdc), 10 ether, 4 ether, 60, 3 ether, KEEPER
        );
        require(KEEPER.balance == 0.5 ether, "stipend");
        require(twap.totalEscrowedWrapped() == 10 ether, "escrow 10");

        TwapSwap.HopRun[] memory runs = _v2Runs(twap.KIND_PULSEX_V1(), wpls, address(usdc));
        vm.prank(KEEPER);
        uint256 out1 = twap.executeChunk(id, pulseX, runs, 3.5 ether);
        require(out1 == 4 ether, "out1");
        require(twap.totalEscrowedWrapped() == 6 ether, "escrow 6");

        uint256 ownerNativeBefore = OWNER.balance;
        vm.prank(OWNER);
        twap.cancelOrder(id);
        require(OWNER.balance == ownerNativeBefore + 6 ether, "refunded native");
        require(twap.totalEscrowedWrapped() == 0, "escrow 0");
        require(!twap.getOrder(id).active, "cancelled");
    }

    function testNativeOutputUnwrapDelivery() public {
        vm.startPrank(OWNER);
        com.approve(address(twap), 100 ether);
        uint256 id = twap.createOrder(
            address(com), address(0), 100 ether, 100 ether, 60, 90 ether, KEEPER
        );
        vm.stopPrank();

        vm.deal(wpls, 1_000 ether);

        TwapSwap.HopRun[] memory runs = _v2Runs(twap.KIND_PULSEX_V2(), address(com), wpls);
        uint256 ownerNativeBefore = OWNER.balance;
        vm.prank(KEEPER);
        uint256 out = twap.executeChunk(id, pulseX, runs, 95 ether);
        require(out == 100 ether, "out");
        require(OWNER.balance == ownerNativeBefore + 100 ether, "native delivered");
    }

    function testMultiRunMixedV2AndV3On9mmAndEthereumUniswap() public {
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

        vm.chainId(1);
        MockWETH wethImpl = new MockWETH();
        MockSwapRouter uniImpl = new MockSwapRouter();
        vm.etch(twap.ETHEREUM_WETH(), address(wethImpl).code);
        vm.etch(twap.UNISWAP_ROUTER(), address(uniImpl).code);
        MockSwapRouter(twap.UNISWAP_ROUTER()).setRateBps(10_000);
        MockSwapRouter(twap.UNISWAP_ROUTER()).setSpendBps(10_000);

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

        vm.prank(KEEPER);
        uint256 out1 = twap.executeChunk(id, pulseX, runs, 95 ether);
        require(out1 == 100 ether, "out1");

        vm.prank(KEEPER);
        vm.expectRevert(TwapSwap.SameBlock.selector);
        twap.executeChunk(id, pulseX, runs, 95 ether);

        vm.roll(block.number + 1);
        vm.prank(KEEPER);
        uint256 out2 = twap.executeChunk(id, pulseX, runs, 95 ether);
        require(out2 == 100 ether, "out2");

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

        com.mintExact(OWNER, total);
        vm.startPrank(OWNER);
        com.approve(address(twap), total);
        uint256 id = twap.createOrder(
            address(com), address(usdc), total, chunk, interval, 1, KEEPER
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
        require(twap.totalEscrowedWrapped() == 0, "zero escrow");
    }
}
