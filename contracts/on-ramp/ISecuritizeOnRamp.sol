/**
 * Copyright 2025 Securitize Inc. All rights reserved.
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

import {IBaseOnRamp} from "./IBaseOnRamp.sol";
import {ISecuritizeNavProvider} from "@securitize/digital_securities/contracts/nav/ISecuritizeNavProvider.sol";

interface ISecuritizeOnRamp is IBaseOnRamp {

    /**
     * @dev Thrown when the parameters provided have different lengths
     * @custom:selector 0x257d48c7
     */
    error IncorrectParamLength();

    /**
     * @dev Thrown when a pre-approved transaction has expired based on block number
     * @custom:selector 0x2e16da03
     */
    error TransactionTooOldError();

    /**
     * @dev Thrown when a function restricted to SecuritizeOnRamp is called by another address
     * @custom:selector 0x2f105e64
     */
    error OnlySecuritizeOnRampError();

    /**
     * @dev Thrown when the destination of a pre-approved transaction is not the on-ramp itself
     * @custom:selector 0x368b72f9
     */
    error InvalidDestinationError();

    /**
     * @dev Thrown when the encoded data of a pre-approved transaction does not target subscribe
     * @custom:selector 0x85116c33
     */
    error InvalidFunctionSelectorError();

    /**
     * @dev Thrown when the investor id inside the subscribe data differs from the signed senderInvestor
     */
    error InvestorIdMismatchError();

    /**
     * @dev Thrown when an investor nonce is advanced to a value that is not greater than the current one
     */
    error InvalidNonceError();

    /**
     * @dev Thrown when the caller is neither a ramp admin nor a DS ISSUER or EXCHANGE
     */
    error UnauthorizedNonceAdvanceError();

    /**
     * @dev Tx type - EIP712
     */
    struct ExecutePreApprovedTransaction {
        string senderInvestor;
        address destination;
        bytes data;
        uint256 nonce;
    }

    /**
     * @dev Emitted when an investor nonce is advanced without executing a pre-approved transaction
     * @param investorId investor (blockchainId)
     * @param oldNonce nonce before the call
     * @param newNonce nonce after the call
     * @param caller account that advanced the nonce
     */
    event InvestorNonceAdvanced(string investorId, uint256 oldNonce, uint256 newNonce, address indexed caller);

    /**
     * @dev Emitted for a new subscription agreement
     * @param _from investor
     * @param _agreementHash Document hash
     */
    event DocumentSigned(address indexed _from, bytes32 _agreementHash);

    /**
     * @dev It does a swap between a Stable Coin ERC-20 token and DSToken.
     * @param _investorId investor sender (blockchainId). BlockchainId should be created by main-api
     * @param _investorWallet: investor wallet
     * @param _investorCountry: investor country
     * @param _investorAttributeIds attributes to set.
     * @param _investorAttributeValues values to set.
     * @param _investorAttributeExpirations expiration values.
     * @param _minOutAmount minimum amount of DSTokens that are acceptable in return
     * @param _liquidityAmount send to custodian wallet
     * @param _blockLimit last block at which the pre-approved transaction can still execute. It is compared with the
     *        EVM `block.number` of the chain the on-ramp is deployed on, so the signer must derive it from that value.
     *        On some L2s `block.number` is the parent chain block number and not the block height reported by the
     *        RPC; there the signer must use the EVM value.
     * @param _agreementHash hash of PDF document created before starting swap operation.
     */
    function subscribe(
        string memory _investorId,
        address _investorWallet,
        string memory _investorCountry,
        uint8[] memory _investorAttributeIds,
        uint256[] memory _investorAttributeValues,
        uint256[] memory _investorAttributeExpirations,
        uint256 _minOutAmount,
        uint256 _liquidityAmount,
        uint256 _blockLimit,
        bytes32 _agreementHash
    ) external;

    /**
     * @dev It does a swap between a Stable Coin ERC-20 token and DSToken.
     * @param _liquidityAmount amount of stable coin that investor will spend
     * @param _minOutAmount minimum amount of DSTokens that are acceptable in return
     */
    function swap(uint256 _liquidityAmount, uint256 _minOutAmount) external;

    /**
     * @dev Validates off-chain EIP-712 message signature and executes encoded transaction data.
     *
     *      Lifetime of a signed payload:
     *        - It is valid until `_blockLimit` (inside the signed subscribe data), until the nonce of
     *          `senderInvestor` changes, or until the signer loses its DS trust role, whichever comes first.
     *        - The investor nonce changes when a payload for that investor executes or when
     *          {advanceInvestorNonce} is called.
     *        - The Securitize signing backend always signs with the nonce read from the contract at signing
     *          time and never with a future nonce. All payloads pending for one investor therefore share the
     *          same nonce: executing one of them invalidates the others, and a payload that can no longer
     *          execute does not block later ones.
     *        - A payload writes the signed country and attributes into the DS registry. To make a registry
     *          revocation hold against payloads signed before it, call {advanceInvestorNonce} for the investor.
     *
     *      The investor id encoded in the subscribe data must be equal to `senderInvestor`.
     * @param signature - eip712 signature
     * @param txData - tx data
     */
    function executePreApprovedTransaction(
        bytes memory signature,
        ExecutePreApprovedTransaction calldata txData
    ) external;

    /**
     * @dev Advances the nonce of an investor, invalidating every pre-approved transaction signed for that
     *      investor with a lower nonce. It can be called while the on-ramp is paused.
     *      Callable by a ramp DEFAULT_ADMIN_ROLE or by a DS ISSUER or EXCHANGE (the roles that sign payloads).
     * @param _investorId investor (blockchainId)
     * @param _newNonce new nonce, strictly greater than the current one
     */
    function advanceInvestorNonce(string calldata _investorId, uint256 _newNonce) external;

    /**
     * @dev Returns nonce per investor
     * @param _investorId investor (blockchainId) - unique identifier for the investor
     * @return uint256 The current nonce value for the specified investor, used for transaction ordering
     */
    function nonceByInvestor(string memory _investorId) external view returns (uint256);

    /**
     * @dev Calculates the amount of DS tokens to be received for a given liquidity amount, including the rate and fee
     * @param _liquidityAmount The amount of liquidity tokens to be converted
     * @return dsTokenAmount The amount of DS tokens that will be received
     * @return rate The current conversion rate between liquidity and DS tokens
     * @return fee The fee amount that will be deducted from the liquidity amount
     */
    function calculateDsTokenAmount(uint256 _liquidityAmount) external view returns (uint256 dsTokenAmount, uint256 rate, uint256 fee);

    /**
     * @dev The current NAV rate provider address
     * @return The address of the NAV rate provider.
     */
    function navProvider() external view returns (ISecuritizeNavProvider);
}
