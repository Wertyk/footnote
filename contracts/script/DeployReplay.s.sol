// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {Script} from "forge-std/Script.sol";
import {console2} from "forge-std/console2.sol";
import {FactRegistry} from "../src/FactRegistry.sol";
import {FootnoteVault} from "../src/FootnoteVault.sol";
import {ReplayPrice} from "../src/ReplayPrice.sol";
import {ThesisGate} from "../src/ThesisGate.sol";

contract DeployReplay is Script {
    uint256 private constant BASE_SEPOLIA_CHAIN_ID = 84532;

    struct Config {
        address publisher;
        address attestor;
        address agent;
    }

    struct Deployed {
        FactRegistry registry;
        ThesisGate gate;
        ReplayPrice price;
        FootnoteVault vault;
    }

    error WrongChain();
    error BadRoles();

    function deployReplay(Config memory config) public returns (Deployed memory deployed) {
        if (block.chainid != BASE_SEPOLIA_CHAIN_ID) revert WrongChain();
        // The CLI opens the replay position with the publisher key.
        if (
            config.publisher == address(0) || config.attestor == address(0) || config.publisher == config.attestor
                || config.agent != config.publisher
        ) revert BadRoles();

        deployed.registry = new FactRegistry(config.publisher, config.attestor);
        deployed.gate = new ThesisGate(address(deployed.registry));
        deployed.price = new ReplayPrice(100e8);
        deployed.vault = new FootnoteVault(
            config.agent, address(deployed.registry), address(deployed.gate), address(deployed.price), true
        );
    }

    function run() external returns (Deployed memory deployed) {
        Config memory config = Config({
            publisher: vm.envAddress("PUBLISHER_ADDRESS"),
            attestor: vm.envAddress("ATTESTOR_ADDRESS"),
            agent: vm.envAddress("AGENT_ADDRESS")
        });

        uint256 key = vm.envUint("PUBLISHER_PRIVATE_KEY");
        if (config.publisher != vm.addr(key) || config.attestor != vm.addr(vm.envUint("ATTESTOR_PRIVATE_KEY"))) {
            revert BadRoles();
        }
        vm.startBroadcast(key);
        deployed = deployReplay(config);
        vm.stopBroadcast();

        console2.log("FactRegistry", address(deployed.registry));
        console2.log("ThesisGate", address(deployed.gate));
        console2.log("ReplayPrice", address(deployed.price));
        console2.log("FootnoteVault", address(deployed.vault));
    }
}
