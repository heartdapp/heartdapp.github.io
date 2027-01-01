// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

import {TwapSwap} from "../src/TwapSwap.sol";
import {MockERC20, MockSwapRouter, MockWETH, Vm} from "./TwapSwap.t.sol";

/// @notice Stateful fuzz handler exercising randomized multi-user TWAP lifecycles.
contract TwapHandler {
    Vm private constant vm = Vm(address(uint160(uint256(keccak256("hevm cheat code")))));

    TwapSwap public immutable twap;
    MockERC20 public immutable tokenA;
    MockERC20 public immutable tokenB;
    address public immutable wpls;
    address public immutable pulseX;
    address public immutable nineMm;

    address[] public actors;
    uint256[] public orderIds;

    constructor(TwapSwap _twap, MockERC20 _tokenA, MockERC20 _tokenB) {
        twap = _twap;
        tokenA = _tokenA;
        tokenB = _tokenB;
        wpls = _twap.PULSECHAIN_WPLS();
        pulseX = _twap.PULSEX_ROUTER();
        nineMm = _twap.NINE_MM_ROUTER();

        actors.push(address(0x1001));
        actors.push(address(0x1002));
        actors.push(address(0x1003));
        for (uint256 i = 0; i < actors.length; i++) {
            tokenA.mintExact(actors[i], 1_000_000 ether);
            vm.deal(actors[i], 1_000 ether);
        }
    }

    function orderCount() external view returns (uint256) {
        return orderIds.length;
    }

    function createErc20Order(uint256 actorSeed, uint96 totalRaw, uint8 chunksRaw, uint16 intervalRaw) external {
        address actor = actors[actorSeed % actors.length];
        uint256 total = (uint256(totalRaw) % 100 ether) + 100;
        uint256 chunks = (uint256(chunksRaw) % 8) + 1;
        uint256 chunkSize = ((total - 1) / chunks) + 1;
        uint32 interval = uint32(uint256(intervalRaw) % 600);
        address keeper = address(uint160(0x5000 + (actorSeed % 5)));

        vm.startPrank(actor);
        tokenA.approve(address(twap), type(uint256).max);
        uint256 id = twap.createOrder(address(tokenA), address(tokenB), total, chunkSize, interval, 1, keeper);
        vm.stopPrank();
        orderIds.push(id);
    }

    function createNativeOrder(uint256 actorSeed, uint96 totalRaw, uint8 chunksRaw, uint16 intervalRaw) external {
        address actor = actors[actorSeed % actors.length];
        uint256 total = (uint256(totalRaw) % 5 ether) + 100;
        if (actor.balance < total + 0.1 ether) vm.deal(actor, total + 10 ether);
        uint256 chunks = (uint256(chunksRaw) % 8) + 1;
        uint256 chunkSize = ((total - 1) / chunks) + 1;
        uint32 interval = uint32(uint256(intervalRaw) % 600);
        address keeper = address(uint160(0x5000 + (actorSeed % 5)));

        vm.prank(actor);
        uint256 id = twap.createOrder{value: total + 0.01 ether}(
            address(0), address(tokenB), total, chunkSize, interval, 1, keeper
        );
        orderIds.push(id);
    }

    function executeOrder(uint256 orderSeed, uint16 warpSeconds) external {
        if (orderIds.length == 0) return;
        uint256 id = orderIds[orderSeed % orderIds.length];
        TwapSwap.Order memory order = twap.getOrder(id);
        if (!order.active) return;

        vm.roll(block.number + 1);
        vm.warp(block.timestamp + order.minInterval + (uint256(warpSeconds) % 120));

        address swapIn = order.tokenIn == address(0) ? wpls : order.tokenIn;
        address swapOut = order.tokenOut == address(0) ? wpls : order.tokenOut;
        TwapSwap.HopRun[] memory runs = new TwapSwap.HopRun[](1);
        address[] memory path = new address[](2);
        path[0] = swapIn;
        path[1] = swapOut;
        runs[0] = TwapSwap.HopRun({kind: twap.KIND_PULSEX_V2(), path: path, v3Path: ""});

        vm.prank(order.keeper);
        twap.executeChunk(id, pulseX, runs, 1);
    }

    function cancelOrder(uint256 orderSeed) external {
        if (orderIds.length == 0) return;
        uint256 id = orderIds[orderSeed % orderIds.length];
        TwapSwap.Order memory order = twap.getOrder(id);
        if (!order.active) return;

        vm.prank(order.owner);
        twap.cancelOrder(id);
    }
}

contract TwapSwapInvariantTest {
    Vm private constant vm = Vm(address(uint160(uint256(keccak256("hevm cheat code")))));

    TwapSwap private twap;
    MockERC20 private tokenA;
    MockERC20 private tokenB;
    TwapHandler private handler;
    address private wpls;
    address private pulseX;
    address private nineMm;

    function setUp() public {
        vm.chainId(369);
        vm.warp(1_700_000_000);

        twap = new TwapSwap();
        wpls = twap.PULSECHAIN_WPLS();
        pulseX = twap.PULSEX_ROUTER();
        nineMm = twap.NINE_MM_ROUTER();

        MockWETH wplsImpl = new MockWETH();
        MockSwapRouter routerImpl = new MockSwapRouter();
        vm.etch(wpls, address(wplsImpl).code);
        vm.etch(pulseX, address(routerImpl).code);
        vm.etch(nineMm, address(routerImpl).code);
        MockSwapRouter(pulseX).setRateBps(10_000);
        MockSwapRouter(pulseX).setSpendBps(10_000);
        MockSwapRouter(nineMm).setRateBps(10_000);
        MockSwapRouter(nineMm).setSpendBps(10_000);

        tokenA = new MockERC20("TOKA");
        tokenB = new MockERC20("TOKB");
        handler = new TwapHandler(twap, tokenA, tokenB);
    }

    function targetContracts() public view returns (address[] memory targets) {
        targets = new address[](1);
        targets[0] = address(handler);
    }

    /// @notice Escrowed wrapped balance must always exactly equal the sum of active native-input orders' remaining amounts.
    function invariant_NativeEscrowExactSolvency() public view {
        uint256 expectedEscrow = 0;
        uint256 count = handler.orderCount();
        for (uint256 i = 0; i < count; i++) {
            uint256 id = handler.orderIds(i);
            TwapSwap.Order memory o = twap.getOrder(id);
            require(o.remaining <= o.totalAmount, "remaining > total");
            if (o.active) {
                require(o.remaining > 0, "active zero remaining");
                require(o.filledChunks < o.totalChunks, "active overfilled");
                if (o.tokenIn == address(0)) {
                    expectedEscrow += o.remaining;
                }
            } else {
                require(o.remaining == 0, "inactive non-zero remaining");
            }
        }
        require(twap.totalEscrowedWrapped() == expectedEscrow, "escrow accounting mismatch");
        require(MockWETH(wpls).balanceOf(address(twap)) >= expectedEscrow, "wpls insolvent");
        require(tokenA.balanceOf(address(twap)) == 0, "non-custodial erc20 in");
        require(tokenB.balanceOf(address(twap)) == 0, "non-custodial erc20 out");
    }

    /// @notice No router approval may ever linger after any sequence of operations.
    function invariant_ZeroLingeringRouterAllowances() public view {
        require(tokenA.allowance(address(twap), pulseX) == 0, "tokenA pulseX allow");
        require(tokenA.allowance(address(twap), nineMm) == 0, "tokenA nineMm allow");
        require(MockWETH(wpls).allowance(address(twap), pulseX) == 0, "wpls pulseX allow");
        require(MockWETH(wpls).allowance(address(twap), nineMm) == 0, "wpls nineMm allow");
    }
}
