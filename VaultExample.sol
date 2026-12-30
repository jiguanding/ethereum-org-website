// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";
import {ERC4626} from "@openzeppelin/contracts/token/ERC20/extensions/ERC4626.sol";

contract TestAsset is ERC20 {
    constructor() ERC20("Test asset", "TEST") {
        _mint(msg.sender, 1000);
    }

    function decimals() public pure override returns (uint8) {
        return 0;
    }
}

contract TestVault is ERC4626 {
    constructor(TestAsset asset) ERC20("Test shares", "SHARES") ERC4626(asset) {}
}

contract ExampleBatch {
    TestVault public immutable vault;

    constructor() {
        TestAsset asset = new TestAsset();
        vault = new TestVault(asset);
        asset.approve(address(vault), type(uint256).max);
    }

    function batch(address owner) external {
        vault.deposit(5, owner);
        vault.mint(5, owner);
        vault.deposit(5, address(this));
    }

    function otherOwner() external {
        vault.deposit(5, address(this));
    }
}
