// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {Script} from "forge-std/Script.sol";
import {console2} from "forge-std/console2.sol";
import {FootnoteVault} from "../src/FootnoteVault.sol";
import {PriceMirror} from "../src/PriceMirror.sol";
import {IFactRegistry} from "../src/interfaces/IFactRegistry.sol";

contract DeployVault is Script {
    uint256 private constant BASE_SEPOLIA_CHAIN_ID = 84532;
    address private constant REGISTRY = 0xd8517874d019a4EBE399db5BA1f75f5B210eA9b1;
    address private constant GATE = 0x3E78fF0D24315Df1f605480BDdBDF0002618fE7C;

    struct Deployed {
        PriceMirror mirror;
        FootnoteVault vault;
    }

    error WrongChain();
    error MissingContract();
    error BadAgent();

    function deployVault(address agent) public returns (Deployed memory deployed) {
        if (block.chainid != BASE_SEPOLIA_CHAIN_ID) revert WrongChain();
        if (REGISTRY.code.length == 0 || GATE.code.length == 0) revert MissingContract();
        // The CLI signs agent, keeper and publisher calls with one key.
        if (agent == address(0) || agent != IFactRegistry(REGISTRY).publisher()) revert BadAgent();

        deployed.mirror = new PriceMirror(agent);
        deployed.vault = new FootnoteVault(agent, REGISTRY, GATE, address(deployed.mirror), false);
    }

    function run() external returns (Deployed memory deployed) {
        uint256 key = vm.envUint("PUBLISHER_PRIVATE_KEY");
        address agent = vm.envAddress("AGENT_ADDRESS");
        if (agent != vm.addr(key)) revert BadAgent();
        vm.startBroadcast(key);
        deployed = deployVault(agent);
        vm.stopBroadcast();

        console2.log("PriceMirror", address(deployed.mirror));
        console2.log("FootnoteVault", address(deployed.vault));
    }
}
