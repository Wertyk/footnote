// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {B20Constants} from "base-std/lib/B20Constants.sol";
import {IB20Factory} from "base-std/interfaces/IB20Factory.sol";

/// @dev Only what the vault uses. The real token is a precompile and is checked on Base Sepolia.
contract MockB20 {
    string public name;
    string public symbol;
    uint8 public decimals;
    uint256 public totalSupply;
    mapping(address => uint256) public balanceOf;
    mapping(bytes32 => mapping(address => bool)) public hasRole;
    mapping(string => string) public extraMetadata;
    address private immutable _factory;

    error AccessControlUnauthorizedAccount(address account, bytes32 neededRole);
    error InsufficientBalance(address sender, uint256 balance, uint256 needed);

    constructor(string memory n, string memory s, address admin, uint8 d) {
        (name, symbol, decimals, _factory) = (n, s, d, msg.sender);
        if (admin != address(0)) hasRole[B20Constants.DEFAULT_ADMIN_ROLE][admin] = true;
    }

    modifier only(bytes32 role) {
        if (msg.sender != _factory && !hasRole[role][msg.sender]) {
            revert AccessControlUnauthorizedAccount(msg.sender, role);
        }
        _;
    }

    function grantRole(bytes32 role, address account) external only(B20Constants.DEFAULT_ADMIN_ROLE) {
        hasRole[role][account] = true;
    }

    function updateExtraMetadata(string calldata key, string calldata value) external only(B20Constants.METADATA_ROLE) {
        extraMetadata[key] = value;
    }

    function updateSupplyCap(uint256) external only(B20Constants.DEFAULT_ADMIN_ROLE) {}

    function mint(address to, uint256 amount) external only(B20Constants.MINT_ROLE) {
        totalSupply += amount;
        balanceOf[to] += amount;
    }

    function burn(uint256 amount) external only(B20Constants.BURN_ROLE) {
        if (balanceOf[msg.sender] < amount) revert InsufficientBalance(msg.sender, balanceOf[msg.sender], amount);
        totalSupply -= amount;
        balanceOf[msg.sender] -= amount;
    }
}

contract MockB20Factory {
    error TokenAlreadyExists(address token);
    error UnsupportedVersion(uint8 version, IB20Factory.B20Variant variant);

    mapping(bytes32 => address) public tokens;

    function createB20(IB20Factory.B20Variant variant, bytes32 salt, bytes calldata params, bytes[] calldata initCalls)
        external
        payable
        returns (address token)
    {
        require(variant == IB20Factory.B20Variant.ASSET && msg.value == 0, "variant");
        IB20Factory.B20AssetCreateParams memory p = abi.decode(params, (IB20Factory.B20AssetCreateParams));
        if (p.version != 1) revert UnsupportedVersion(p.version, variant);
        bytes32 key = keccak256(abi.encode(msg.sender, salt));
        if (tokens[key] != address(0)) revert TokenAlreadyExists(tokens[key]);
        token = address(new MockB20(p.name, p.symbol, p.initialAdmin, p.decimals));
        tokens[key] = token;
        for (uint256 i; i < initCalls.length; i++) {
            (bool ok, bytes memory data) = token.call(initCalls[i]);
            if (!ok) {
                assembly { revert(add(data, 32), mload(data)) }
            }
        }
    }
}
