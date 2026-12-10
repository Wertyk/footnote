// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {Script} from "forge-std/Script.sol";
import {console2} from "forge-std/console2.sol";
import {Arena} from "../src/Arena.sol";
import {IFactRegistry} from "../src/interfaces/IFactRegistry.sol";

contract DeployArena is Script {
    uint256 private constant BASE_SEPOLIA_CHAIN_ID = 84532;
    address private constant REGISTRY = 0xd8517874d019a4EBE399db5BA1f75f5B210eA9b1;
    address private constant GATE = 0x3E78fF0D24315Df1f605480BDdBDF0002618fE7C;

    error WrongChain();
    error MissingContract();
    error BadAnalyst();

    function deployArena(address analyst) public returns (Arena) {
        if (block.chainid != BASE_SEPOLIA_CHAIN_ID) revert WrongChain();
        if (REGISTRY.code.length == 0 || GATE.code.length == 0) revert MissingContract();

        IFactRegistry registry = IFactRegistry(REGISTRY);
        if (analyst == address(0) || analyst == registry.publisher() || analyst == registry.attestor()) {
            revert BadAnalyst();
        }

        return new Arena(GATE, REGISTRY, analyst);
    }

    function run() external returns (Arena arena) {
        address analyst = vm.envAddress("ANALYST_ADDRESS");

        vm.startBroadcast(vm.envUint("PUBLISHER_PRIVATE_KEY"));
        arena = deployArena(analyst);
        vm.stopBroadcast();

        console2.log("Arena", address(arena));
    }
}
