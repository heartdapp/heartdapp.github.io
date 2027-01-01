// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

import {TwapSwap} from "../src/TwapSwap.sol";

interface VmDeploy {
    function startBroadcast() external;
    function stopBroadcast() external;
}

/**
 * @notice Deterministic CREATE2 deployment for TwapSwap.
 *         Identical bytecode + salt yields the same address on both Ethereum (1) and PulseChain (369).
 *
 * Example (PulseChain):
 *   forge script script/DeployTwapSwap.s.sol:DeployTwapSwap \
 *     --rpc-url https://rpc.pulsechain.com \
 *     --broadcast --verify
 */
contract DeployTwapSwap {
    VmDeploy private constant vm = VmDeploy(address(uint160(uint256(keccak256("hevm cheat code")))));
    bytes32 public constant SALT = keccak256("heartdapp.TwapSwap.v1");

    function run() external returns (TwapSwap deployed) {
        vm.startBroadcast();
        deployed = new TwapSwap{salt: SALT}();
        vm.stopBroadcast();
    }
}
