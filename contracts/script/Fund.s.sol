// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {Script} from "forge-std/Script.sol";
import {console2} from "forge-std/console2.sol";

interface IL1StandardBridge {
    function otherBridge() external view returns (address);
    function depositETHTo(address to, uint32 minGasLimit, bytes calldata extraData) external payable;
}

/// @notice Переводит тестовый ETH из Ethereum Sepolia на три рабочих адреса в Base Sepolia.
/// Адрес моста равен L2StandardBridge.otherBridge() в Base Sepolia, прочитан 1.12.2026.
contract Fund is Script {
    uint256 private constant ETHEREUM_SEPOLIA_CHAIN_ID = 11155111;
    address private constant L2_STANDARD_BRIDGE = 0x4200000000000000000000000000000000000010;
    IL1StandardBridge private constant BRIDGE = IL1StandardBridge(0xfd0Bf71F60660E2f608ed56e1659C450eB113120);

    uint256 private constant PUBLISHER_AMOUNT = 0.02 ether;
    uint256 private constant ANALYST_AMOUNT = 0.02 ether;
    uint256 private constant ATTESTOR_AMOUNT = 0.004 ether;
    uint256 private constant GAS_RESERVE = 0.003 ether;

    error WrongChain();
    error WrongBridge();
    error WrongKey();
    error NotEnoughEth(uint256 balance);

    function run() external {
        if (block.chainid != ETHEREUM_SEPOLIA_CHAIN_ID) revert WrongChain();
        if (BRIDGE.otherBridge() != L2_STANDARD_BRIDGE) revert WrongBridge();

        uint256 key = vm.envUint("PUBLISHER_PRIVATE_KEY");
        address publisher = vm.envAddress("PUBLISHER_ADDRESS");
        if (vm.addr(key) != publisher) revert WrongKey();
        if (publisher.balance < PUBLISHER_AMOUNT + ANALYST_AMOUNT + ATTESTOR_AMOUNT + GAS_RESERVE) {
            revert NotEnoughEth(publisher.balance);
        }

        vm.startBroadcast(key);
        _bridge(publisher, PUBLISHER_AMOUNT);
        _bridge(vm.envAddress("ANALYST_ADDRESS"), ANALYST_AMOUNT);
        _bridge(vm.envAddress("ATTESTOR_ADDRESS"), ATTESTOR_AMOUNT);
        vm.stopBroadcast();
    }

    function _bridge(address to, uint256 amount) private {
        BRIDGE.depositETHTo{value: amount}(to, 200_000, "");
        console2.log("bridged", to, amount);
    }
}
