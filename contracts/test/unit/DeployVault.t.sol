// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {Test} from "forge-std/Test.sol";
import {DeployReplay} from "../../script/DeployReplay.s.sol";
import {DeployVault} from "../../script/DeployVault.s.sol";
import {FactRegistry} from "../../src/FactRegistry.sol";

contract DeployVaultUnitTest is Test {
    address private constant REGISTRY = 0xd8517874d019a4EBE399db5BA1f75f5B210eA9b1;
    address private constant GATE = 0x3E78fF0D24315Df1f605480BDdBDF0002618fE7C;

    DeployVault private _script;
    address private _publisher = makeAddr("publisher");
    address private _attestor = makeAddr("attestor");

    function setUp() public {
        vm.chainId(84532);
        vm.etch(REGISTRY, address(new FactRegistry(_publisher, _attestor)).code);
        vm.etch(GATE, hex"00");
        _script = new DeployVault();
    }

    function test_wiresLiveVaultAndAcceptsPublisherAsAgent() public {
        DeployVault.Deployed memory deployed = _script.deployVault(_publisher);
        assertEq(deployed.vault.agent(), _publisher);
        assertEq(deployed.vault.registry(), REGISTRY);
        assertEq(deployed.vault.gate(), GATE);
        assertEq(deployed.vault.prices(), address(deployed.mirror));
        assertEq(deployed.mirror.keeper(), _publisher);
        assertFalse(deployed.vault.isReplay());
        assertEq(deployed.vault.tokenOf(2488), address(0));
    }

    function test_wrongChainPrecedesMissingContractsAndInvalidRoles() public {
        vm.chainId(8453);
        vm.etch(REGISTRY, "");
        vm.expectRevert(DeployVault.WrongChain.selector);
        _script.deployVault(address(0));
    }

    function test_bothExistingContractsNeedCode() public {
        vm.etch(GATE, "");
        vm.expectRevert(DeployVault.MissingContract.selector);
        _script.deployVault(_publisher);
        vm.etch(GATE, hex"00");
        vm.etch(REGISTRY, "");
        vm.expectRevert(DeployVault.MissingContract.selector);
        _script.deployVault(_publisher);
    }

    function test_agentIsThePublisher() public {
        vm.expectRevert(DeployVault.BadAgent.selector);
        _script.deployVault(makeAddr("someone"));
    }

    function test_agentCannotBeZeroOrAttestor() public {
        vm.expectRevert(DeployVault.BadAgent.selector);
        _script.deployVault(address(0));
        vm.expectRevert(DeployVault.BadAgent.selector);
        _script.deployVault(_attestor);
    }
}

contract DeployReplayUnitTest is Test {
    DeployReplay private _script;
    DeployReplay.Config private _config;

    function setUp() public {
        vm.chainId(84532);
        _script = new DeployReplay();
        _config = DeployReplay.Config(makeAddr("publisher"), makeAddr("attestor"), makeAddr("publisher"));
    }

    function test_wiresSeparateReplayContracts() public {
        DeployReplay.Deployed memory deployed = _script.deployReplay(_config);
        assertEq(deployed.registry.publisher(), _config.publisher);
        assertEq(deployed.registry.attestor(), _config.attestor);
        assertEq(deployed.vault.registry(), address(deployed.registry));
        assertEq(deployed.vault.gate(), address(deployed.gate));
        assertEq(deployed.vault.agent(), _config.agent);
        assertEq(deployed.vault.prices(), address(deployed.price));
        assertTrue(deployed.vault.isReplay());
        vm.warp(2 days);
        (uint256 answer, uint256 updatedAt) = deployed.price.priceOf(2488);
        assertEq(answer, 100e8);
        assertEq(updatedAt, 2 days);
        assertEq(deployed.vault.tokenOf(2488), address(0));
    }

    function test_onlyBaseSepolia() public {
        vm.chainId(1);
        vm.expectRevert(DeployReplay.WrongChain.selector);
        _script.deployReplay(_config);
    }

    function _refused() private {
        vm.expectRevert(DeployReplay.BadRoles.selector);
        _script.deployReplay(_config);
    }

    function test_publisherAndAttestorMustDiffer() public {
        _config.attestor = _config.publisher;
        _refused();
    }

    function test_agentIsThePublisher() public {
        _config.agent = makeAddr("agent");
        _refused();
    }

    function test_runNeedsTheKeysOfBothRoles() public {
        (address publisher, uint256 publisherKey) = makeAddrAndKey("publisher");
        (address attestor, uint256 attestorKey) = makeAddrAndKey("attestor");
        vm.setEnv("PUBLISHER_ADDRESS", vm.toString(publisher));
        vm.setEnv("AGENT_ADDRESS", vm.toString(publisher));
        vm.setEnv("ATTESTOR_ADDRESS", vm.toString(attestor));
        vm.setEnv("PUBLISHER_PRIVATE_KEY", vm.toString(publisherKey));
        vm.setEnv("ATTESTOR_PRIVATE_KEY", vm.toString(publisherKey));
        vm.expectRevert(DeployReplay.BadRoles.selector);
        _script.run();

        vm.setEnv("ATTESTOR_PRIVATE_KEY", vm.toString(attestorKey));
        assertEq(_script.run().registry.attestor(), attestor);

        vm.setEnv("PUBLISHER_PRIVATE_KEY", vm.toString(attestorKey));
        vm.expectRevert(DeployReplay.BadRoles.selector);
        _script.run();
    }

    function test_noZeroRoles() public {
        _config.attestor = address(0);
        _refused();
        _config.attestor = makeAddr("attestor");
        (_config.publisher, _config.agent) = (address(0), address(0));
        _refused();
    }
}
