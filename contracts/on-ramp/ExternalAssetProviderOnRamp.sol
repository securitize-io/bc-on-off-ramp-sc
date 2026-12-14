/**
 * Copyright 2026 Securitize Inc. All rights reserved.
 *
 * SPDX-License-Identifier: Apache-2.0
 *
 * Licensed under the Apache License, Version 2.0 (the "License");
 * you may not use this file except in compliance with the License.
 * You may obtain a copy of the License at
 *
 *     http://www.apache.org/licenses/LICENSE-2.0
 *
 * Unless required by applicable law or agreed to in writing, software
 * distributed under the License is distributed on an "AS IS" BASIS,
 * WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
 * See the License for the specific language governing permissions and
 * limitations under the License.
 */
pragma solidity ^0.8.22;

import {SecuritizeOnRamp} from "./SecuritizeOnRamp.sol";
import {BaseOnRamp} from "./BaseOnRamp.sol";
import {IBaseOnRamp} from "./IBaseOnRamp.sol";
import {BaseOnOffRamp} from "../common/BaseOnOffRamp.sol";
import {IOnOffRamp} from "../common/IOnOffRamp.sol";
import {IExternalAssetProvider} from "./provider/IExternalAssetProvider.sol";
import {IERC20Metadata} from "@openzeppelin/contracts/token/ERC20/extensions/IERC20Metadata.sol";

/**
 * @title ExternalAssetProviderOnRamp
 * @notice Securitize on-ramp specialized to source the asset through Grove Basin via an
 *         {ExternalAssetProvider}.
 * @dev    Identical to {SecuritizeOnRamp} except for how the asset amount is quoted. The base
 *         on-ramp derives `dsTokenAmount` from the Securitize NAV; this on-ramp derives it from the
 *         Grove Basin exact-in quote ({IExternalAssetProvider.quoteAsset}) over the net liquidity.
 *
 *         Because the provider's {ExternalAssetProvider.supplyExactIn} executes the same exact-in
 *         swap, the asset amount this on-ramp forwards in the two-step flow
 *         ({_executeAssetTransfer}) equals what Grove Basin delivers — so two-step leaves no dust and
 *         never reverts on a benign NAV/Grove Basin divergence. The provider still cross-checks the
 *         Grove Basin quote against the Securitize NAV tolerance band.
 *
 *         Delivery is two-step only: single-step passes the investor as the swap receiver, which the
 *         PSM adapter rejects. It is refused at initialization, at the setter and at execution — see
 *         {SingleStepNotSupported}.
 *
 *         The Securitize fee is unchanged: it is charged on the gross liquidity (sent to the fee
 *         collector in {BaseOnRamp._executeLiquidityTransfer}) before any Grove Basin interaction,
 *         and only the net is swapped — which is exactly the amount quoted here.
 */
contract ExternalAssetProviderOnRamp is SecuritizeOnRamp {
    /**
     * @notice Thrown when bridge mode is enabled on this on-ramp.
     * @dev The {ExternalAssetProvider} settles the net liquidity same-chain (it must arrive on the
     *      provider before {ExternalAssetProvider.supplyExactIn} runs). Bridge mode routes the net
     *      cross-chain instead, so it is structurally incompatible with this on-ramp and rejected.
     */
    error BridgeModeNotSupported();

    /**
     * @notice Thrown when single-step delivery is configured or reached on this on-ramp.
     * @dev The external provider is a PSM adapter that binds the swap receiver per direction
     *      ({IPSMAdapter.ReceiverNotApproved}). Single-step passes the investor — an arbitrary,
     *      unbounded address — as the receiver, so the adapter rejects it and every subscription
     *      reverts. Two-step passes this on-ramp, a fixed address the adapter can be wired to, and is
     *      also the mode RWA compliance requires (the DSToken is delivered from the whitelisted
     *      on-ramp address). Single-step is therefore rejected outright rather than documented as a
     *      configuration to avoid.
     */
    error SingleStepNotSupported();

    /// @dev Thrown by {updateCustodianWallet}: the custodian wallet of this on-ramp is fixed to its provider
    error CustodianWalletUpdateNotSupported();

    /// @custom:oz-upgrades-unsafe-allow constructor
    constructor() {
        _disableInitializers();
    }

    /**
     * @notice Proxy initializer; identical to {SecuritizeOnRamp.initialize}.
     * @dev Forwards to the parent initializer (which carries the `initializer`/`onlyProxy` guards),
     *      so it is declared on this leaf contract for the upgrades tooling without re-applying the
     *      one-shot `initializer` modifier (which would revert on the nested parent call).
     *
     *      Two-step is enabled here rather than left to a post-deploy toggle: `twoStepTransfer`
     *      defaults to `false`, which is single-step — the mode this on-ramp cannot serve. Leaving the
     *      default in place would ship an on-ramp that reverts every subscription until an admin
     *      remembered to flip it. See {SingleStepNotSupported}.
     * @param _dsToken DSToken (asset) address.
     * @param _liquidity Liquidity token (stablecoin) address.
     * @param _navProvider Securitize NAV provider address.
     * @param _feeManager Fee manager address.
     * @param _custodianWallet Custodian wallet (the {ExternalAssetProvider}).
     */
    function initialize(
        address _dsToken,
        address _liquidity,
        address _navProvider,
        address _feeManager,
        address _custodianWallet
    ) public override {
        super.initialize(_dsToken, _liquidity, _navProvider, _feeManager, _custodianWallet);
        twoStepTransfer = true;
        emit TwoStepTransferUpdated(true);
    }

    /**
     * @notice Enables two-step transfer; single-step is rejected on this on-ramp.
     * @dev Mirrors {updateBridgeParams}: a mode the wired counterparty cannot serve is refused at the
     *      setter instead of being left as a valid-looking configuration that bricks the ramp. See
     *      {SingleStepNotSupported} for why the adapter rejects an investor as the swap receiver.
     * @param _twoStepTransfer Desired two-step transfer flag; must be `true`.
     */
    function toggleTwoStepTransfer(bool _twoStepTransfer) public override(BaseOnOffRamp, IOnOffRamp) {
        if (!_twoStepTransfer) {
            revert SingleStepNotSupported();
        }
        super.toggleTwoStepTransfer(_twoStepTransfer);
    }

    /**
     * @notice Changing the custodian wallet is not supported by this on-ramp.
     * @dev The custodian wallet must be the {ExternalAssetProvider} this on-ramp is wired to, because the
     *      provider swaps the net liquidity it receives. Rewiring means deploying a new on-ramp.
     */
    function updateCustodianWallet(address) external pure override(BaseOnRamp, IBaseOnRamp) {
        revert CustodianWalletUpdateNotSupported();
    }

    /**
     * @notice Disabled on this on-ramp: bridge mode is incompatible with the same-chain provider.
     * @dev The {ExternalAssetProvider} requires the subscription's net liquidity to be settled on it
     *      (same chain, `custodianWallet == provider`) before {ExternalAssetProvider.supplyExactIn}
     *      swaps it through Grove Basin. Bridge mode in {BaseOnRamp._executeLiquidityTransfer} instead
     *      forwards the net cross-chain, so the provider would revert every subscription with
     *      {ExternalAssetProvider.InsufficientLiquidityToSwap}. Rather than let an admin brick the
     *      ramp through a valid-looking configuration, this leaf on-ramp rejects the call outright.
     *      On a fresh deployment bridge mode therefore stays off (its default), since this override
     *      blocks every new write to the base parameters. It does not clear existing values: a proxy
     *      upgraded in place from an implementation that exposed the inherited setter keeps any bridge
     *      parameters it already had, {BaseOnRamp._executeLiquidityTransfer} still bridges with them,
     *      and they can only be cleared through another upgrade. Check that `bridgeChainId` and
     *      `USDCBridge` are zero before such an upgrade. Parameters are intentionally unused.
     */
    function updateBridgeParams(uint16, address) external pure override(BaseOnRamp, IBaseOnRamp) {
        revert BridgeModeNotSupported();
    }

    /**
     * @inheritdoc SecuritizeOnRamp
     * @dev Sizes the asset amount from the Grove Basin exact-in quote over the net liquidity (after
     *      the Securitize fee), instead of the NAV conversion used by the base on-ramp, so the
     *      forwarded amount matches the swap output in {ExternalAssetProvider.supplyExactIn}. `rate` is
     *      still reported from the NAV provider for the `Swap` event and off-chain reference.
     */
    function calculateDsTokenAmount(
        uint256 _liquidityAmount
    ) public view override returns (uint256 dsTokenAmount, uint256 rate, uint256 fee) {
        fee = feeManager.getFee(_liquidityAmount);
        uint256 netLiquidity = _liquidityAmount - fee;

        rate = navProvider.rate();
        dsTokenAmount = IExternalAssetProvider(address(assetProvider)).quoteAsset(netLiquidity);
    }

    /**
     * @notice Sources the asset by binding the Grove Basin swap to the subscription's net liquidity.
     * @dev Drives the {ExternalAssetProvider} through {IExternalAssetProvider.supplyExactIn}, binding
     *      the Grove Basin swap to `netLiquidity` (the net just settled on the provider) instead of
     *      the provider's on-hand balance. This makes a stray liquidity-token donation to the provider
     *      irrelevant to the swap: it is neither swept nor able to revert the subscription.
     *
     *      Delivery is always two-step. The flag is still checked rather than assumed: a proxy
     *      upgraded into this implementation may carry `twoStepTransfer == false` from before the
     *      setter guard existed, and a silent single-step attempt there would surface as an
     *      unattributable revert from inside the adapter. Failing with {SingleStepNotSupported} names
     *      the cause at the boundary that owns it.
     */
    function _executeAssetTransfer(address to, uint256 amount, uint256 netLiquidity) internal override {
        if (!twoStepTransfer) {
            revert SingleStepNotSupported();
        }
        IExternalAssetProvider provider = IExternalAssetProvider(address(assetProvider));
        provider.supplyExactIn(address(this), netLiquidity, amount);
        IERC20Metadata(address(dsToken)).transfer(to, amount);
    }
}
