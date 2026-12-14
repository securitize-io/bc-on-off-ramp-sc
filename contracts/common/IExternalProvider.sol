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

import {IGroveBasin} from "../off-ramp/third-party-contracts/IGroveBasin.sol";
import {Errors} from "./Errors.sol";

/**
 * @title IExternalProvider
 * @notice Common surface shared by the on-ramp and off-ramp providers that route swaps through
 *         Grove Basin (PSM3). Both directions wire {liquidityToken} as Grove Basin's
 *         `collateralToken` and {asset} as its `creditToken`, and protect each swap with a NAV vs
 *         Grove Basin preview tolerance band.
 */
interface IExternalProvider is Errors {
    /**
     * @dev Emitted when the owner updates the Grove Basin contract address.
     * @param oldGroveBasin Previous Grove Basin address.
     * @param newGroveBasin New Grove Basin address.
     */
    event ExternalProviderUpdated(address oldGroveBasin, address newGroveBasin);

    /**
     * @dev Emitted when the owner updates the Grove Basin referral code.
     * @param oldReferralCode Previous referral code.
     * @param newReferralCode New referral code.
     */
    event ReferralCodeUpdated(uint256 oldReferralCode, uint256 newReferralCode);

    /**
     * @dev Emitted when the owner updates the NAV vs Grove Basin preview tolerance.
     * @param oldTolerance Previous tolerance value.
     * @param newTolerance New tolerance value.
     */
    event RateToleranceUpdated(uint256 oldTolerance, uint256 newTolerance);

    /**
     * @dev Emitted when an admin rescues tokens stuck on the provider (e.g. a token donation).
     * @param token Rescued ERC-20 token address.
     * @param to Recipient of the rescued tokens.
     * @param amount Amount rescued.
     */
    event TokensRescued(address indexed token, address indexed to, uint256 amount);

    /**
     * @dev Thrown when the legacy {ILiquidityProvider.supplyTo}/{IAssetProvider.supplyTo} entrypoint
     *      is called on an external Grove Basin provider. These providers bind each swap to the exact
     *      input amount of the current operation and must be driven through their `supplyExactIn`
     *      entrypoint by the companion external ramp; the balance-based entrypoint is disabled.
     * @dev Selector: 0x1d3f4c1b
     */
    error DirectSupplyNotSupported();

    /**
     * @dev Thrown when {rateTolerance} exceeds {TOLERANCE_DENOMINATOR}.
     * @param tolerance Invalid tolerance value.
     * @dev Selector: 0x290b405f
     */
    error InvalidRateToleranceError(uint256 tolerance);

    /**
     * @dev Thrown when a Grove Basin candidate address has no contract bytecode.
     * @param account Address that is not a contract.
     * @dev Selector: 0x8a8b41ec
     */
    error NotAContract(address account);

    /**
     * @dev Thrown when a Grove Basin candidate's `collateralToken` does not match {liquidityToken}.
     * @param expected Configured liquidity token address.
     * @param actual Candidate `collateralToken` address.
     * @dev Selector: 0x58534988
     */
    error CollateralTokenMismatch(address expected, address actual);

    /**
     * @dev Thrown when a Grove Basin candidate's `creditToken` does not match the configured asset.
     * @param expected Configured asset token address.
     * @param actual Candidate `creditToken` address.
     * @dev Selector: 0x9e3b0bcb
     */
    error CreditTokenMismatch(address expected, address actual);

    /**
     * @dev Thrown when Grove Basin reports a zero-address custodian (pocket).
     * @dev Selector: 0x9a72c107
     */
    error PocketZeroAddressError();

    /**
     * @dev Thrown when a Grove Basin candidate's `swapToken` overlaps with either the configured
     *      liquidity token (`collateralToken`) or the configured asset (`creditToken`). The custodian
     *      resolution in {BaseExternalProvider._custodianOf} keys off `swapToken`, so an overlap would
     *      misroute inventory accounting for one of the two swap legs.
     * @param swapToken Candidate `swapToken` that collides with the liquidity token or the asset.
     * @dev Selector: 0x1ac614c6
     */
    error SwapTokenOverlap(address swapToken);

    /**
     * @dev Thrown when the Grove Basin preview is below the minimum NAV tolerance band.
     * @param navQuote Securitize NAV quote before fees.
     * @param groveBasinPreview Grove Basin preview quote.
     * @param tolerance Active {rateTolerance} value.
     * @dev Selector: 0x2cf03264
     */
    error MinRateDivergenceError(uint256 navQuote, uint256 groveBasinPreview, uint256 tolerance);

    /**
     * @dev Thrown when the Grove Basin preview is above the maximum NAV tolerance band.
     * @param navQuote Securitize NAV quote before fees.
     * @param groveBasinPreview Grove Basin preview quote.
     * @param tolerance Active {rateTolerance} value.
     * @dev Selector: 0xde75f695
     */
    error MaxRateDivergenceError(uint256 navQuote, uint256 groveBasinPreview, uint256 tolerance);

    /**
     * @dev Thrown when the ramp linked to the provider does not have two-step transfer enabled.
     *      Both external providers are incompatible with the single-step flow: the off-ramp
     *      {ExternalLiquidityProvider} needs the redeemed asset transferred to it before the swap, and
     *      the on-ramp {ExternalAssetProvider} needs the on-ramp — not the investor — as the swap
     *      receiver, which is the only receiver a PSM adapter accepts.
     * @dev Selector: 0x55ab5ab8
     */
    error TwoStepTransferRequired();

    /**
     * @notice Rescues tokens stuck on the provider (e.g. a token donation) to a recipient.
     * @dev The external providers bind each swap to the exact input amount of the current operation,
     *      so any stray balance is ignored by the swap and can be swept out here without affecting
     *      liveness. Restricted to the admin role.
     * @param _token ERC-20 token to rescue.
     * @param _to Recipient of the rescued tokens.
     * @param _amount Amount to rescue.
     */
    function rescueTokens(address _token, address _to, uint256 _amount) external;

    /**
     * @notice Sets a new Grove Basin contract address.
     * @param _groveBasin New Grove Basin (PSM3) address.
     */
    function setExternalProvider(address _groveBasin) external;

    /**
     * @notice Sets the referral code forwarded to Grove Basin on each swap.
     * @param _referralCode New referral code.
     */
    function setReferralCode(uint256 _referralCode) external;

    /**
     * @notice Sets the trust placed in the Grove Basin preview relative to the Securitize NAV.
     * @dev In units of {TOLERANCE_DENOMINATOR} (1_000 = 1%). `0` requires the preview to equal the
     *      NAV exactly (zero trust); {TOLERANCE_DENOMINATOR} (100%) skips the divergence check
     *      entirely (full trust); any value in between enforces a symmetric tolerance band.
     *
     *      Note: `0` requires strict equality, so a venue with fees or rounding reverts, but it is
     *      not a kill switch: a venue that quotes exactly at the NAV (for example a 1:1 pegged adapter
     *      with no fee while the NAV is at par) still passes. Use `pause()` on the provider to disable
     *      external sourcing; `0` is not a "tight band" either (the smallest meaningful band is `1`).
     * @param _rateTolerance New tolerance in units of {TOLERANCE_DENOMINATOR} (1_000 = 1%).
     */
    function setRateTolerance(uint256 _rateTolerance) external;

    /**
     * @notice Denominator for {rateTolerance}; 100_000 equals 100%.
     * @return The tolerance denominator.
     */
    function TOLERANCE_DENOMINATOR() external view returns (uint256);

    /**
     * @notice Default {rateTolerance} applied on initialization (1_000 = 1%).
     * @return The default tolerance value.
     */
    function DEFAULT_RATE_TOLERANCE() external view returns (uint256);

    /**
     * @notice Maximum allowed divergence between Securitize NAV and Grove Basin preview quotes.
     * @return The active tolerance value.
     */
    function rateTolerance() external view returns (uint256);

    /**
     * @notice The referral code forwarded to Grove Basin on each swap.
     * @return The referral code.
     */
    function referralCode() external view returns (uint256);

    /**
     * @notice The Grove Basin (PSM3) contract used to perform swaps.
     * @return The Grove Basin contract.
     */
    function externalProvider() external view returns (IGroveBasin);
}
