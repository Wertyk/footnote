// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {Script} from "forge-std/Script.sol";
import {console2} from "forge-std/console2.sol";
import {Arena} from "../src/Arena.sol";
import {FactRegistry} from "../src/FactRegistry.sol";
import {PlayerRegistry} from "../src/PlayerRegistry.sol";
import {ThesisGate} from "../src/ThesisGate.sol";

contract Deploy is Script {
    uint256 private constant BASE_SEPOLIA_CHAIN_ID = 84532;
    address private constant SIGNER_REGISTRY = 0x4f15593fbF7e3491d15080e1610E7AF8deBA1a02;

    struct Config {
        address publisher;
        address attestor;
        address analyst;
        address signerRegistry;
    }

    struct Deployed {
        FactRegistry registry;
        ThesisGate gate;
        Arena arena;
        PlayerRegistry players;
    }

    error WrongChain();
    error WrongSignerRegistry();
    error BadRoles();

    function deployAll(Config memory config) public returns (Deployed memory deployed) {
        if (block.chainid != BASE_SEPOLIA_CHAIN_ID) revert WrongChain();
        if (config.signerRegistry != SIGNER_REGISTRY || config.signerRegistry.code.length == 0) {
            revert WrongSignerRegistry();
        }
        if (
            config.publisher == address(0) || config.attestor == address(0) || config.analyst == address(0)
                || config.publisher == config.attestor || config.publisher == config.analyst
                || config.attestor == config.analyst
        ) revert BadRoles();

        deployed.registry = new FactRegistry(config.publisher, config.attestor);
        deployed.gate = new ThesisGate(address(deployed.registry));
        deployed.arena = new Arena(address(deployed.gate), address(deployed.registry), config.analyst);
        deployed.players = new PlayerRegistry(config.signerRegistry);
    }

    function run() external returns (Deployed memory deployed) {
        Config memory config = Config({
            publisher: vm.envAddress("PUBLISHER_ADDRESS"),
            attestor: vm.envAddress("ATTESTOR_ADDRESS"),
            analyst: vm.envAddress("ANALYST_ADDRESS"),
            signerRegistry: SIGNER_REGISTRY
        });

        vm.startBroadcast(vm.envUint("PUBLISHER_PRIVATE_KEY"));
        deployed = deployAll(config);
        vm.stopBroadcast();

        console2.log("FactRegistry", address(deployed.registry));
        console2.log("ThesisGate", address(deployed.gate));
        console2.log("Arena", address(deployed.arena));
        console2.log("PlayerRegistry", address(deployed.players));
    }
}
