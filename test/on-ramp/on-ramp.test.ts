import { expect } from 'chai';
import { loadFixture } from '@nomicfoundation/hardhat-network-helpers';
import {
    deployOnRampAllowance,
    deployOnRampAllowanceLiquidity3Decimals,
    deployOnRampAllowanceLiquidity8Decimals,
    deployOnRampMinting,
    HASH
} from './fixture';
import { Contract, ethers } from 'ethers';
import hre from 'hardhat';
import { eip712OnRamp } from './eip-712.helper';
import { HardhatEthersSigner } from '@nomicfoundation/hardhat-ethers/signers';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const buildTypedData = async (onRamp: Contract, subscribeParams: any) => {
    const data = onRamp.interface.encodeFunctionData('subscribe', subscribeParams);
    const nonce = await onRamp.nonceByInvestor('1');

    return {
        senderInvestor: '1',
        destination: await onRamp.getAddress(),
        executor: ethers.ZeroAddress,
        data,
        nonce,
    };
};

describe('On-Ramp Unit Tests', function () {
    describe('Creation', function () {
        it('Should fail when trying to initialize twice', async function () {
            const { onRamp, unknownWallet } = await loadFixture(deployOnRampAllowance);
            await expect(
                onRamp.initialize(unknownWallet, unknownWallet, unknownWallet, unknownWallet, unknownWallet),
            ).revertedWithCustomError(onRamp, 'InvalidInitialization');
        });

        it('Should get version correctly', async function () {
            const { onRamp } = await loadFixture(deployOnRampAllowance);
            expect(await onRamp.getInitializedVersion()).to.equal(1);
        });

        it('Should get implementation address correctly', async function () {
            const { onRamp } = await loadFixture(deployOnRampAllowance);
            // eslint-disable-next-line @typescript-eslint/no-unused-expressions
            expect(await onRamp.getImplementationAddress()).to.be.exist;
        });
    });

    describe('Pause/Unpause', function () {
        it('Should fail when trying to pause with unauthorized wallet', async function () {
            const { onRamp, unknownWallet } = await loadFixture(deployOnRampAllowance);
            const onRampFromUnauthorized = await onRamp.connect(unknownWallet);
            await expect(onRampFromUnauthorized.pause()).revertedWithCustomError(onRamp, 'AccessControlUnauthorizedAccount');
        });
    });

    describe('Set asset provider', function () {
        it('Should fail when trying to set an asset provider with unauthorized wallet', async function () {
            const { onRamp, assetProvider, unknownWallet } = await loadFixture(deployOnRampAllowance);
            const onRampFromUnauthorized = await onRamp.connect(unknownWallet);
            await expect(onRampFromUnauthorized.updateAssetProvider(assetProvider)).revertedWithCustomError(
                onRamp,
                'AccessControlUnauthorizedAccount',
            );
        });

        it('Should set a new asset provider', async function () {
            const { onRamp, assetProvider } = await loadFixture(deployOnRampAllowance);
            await expect(onRamp.updateAssetProvider(assetProvider))
                .emit(onRamp, 'AssetProviderUpdated')
                .withArgs(assetProvider, assetProvider);
            expect(await onRamp.assetProvider()).to.equal(assetProvider);
        });
    });

    describe('Set nav provider', function () {
        it('Should fail when trying to set a nav provider with unauthorized wallet', async function () {
            const { onRamp, navMock, unknownWallet } = await loadFixture(deployOnRampAllowance);
            const onRampFromUnauthorized = await onRamp.connect(unknownWallet);
            await expect(onRampFromUnauthorized.updateNavProvider(navMock)).revertedWithCustomError(
                onRamp,
                'AccessControlUnauthorizedAccount',
            );
        });

        it('Should set a new nav provider', async function () {
            const { onRamp, navMock } = await loadFixture(deployOnRampAllowance);
            await expect(onRamp.updateNavProvider(navMock))
                .emit(onRamp, 'NavProviderUpdated')
                .withArgs(navMock, navMock);
            expect(await onRamp.navProvider()).to.equal(navMock);
        });
    });

    describe('Set min subscription amount', function () {
        it('Should fail when trying to set new subscription amount with unauthorized wallet', async function () {
            const { onRamp, unknownWallet } = await loadFixture(deployOnRampAllowance);
            const onRampFromUnauthorized = await onRamp.connect(unknownWallet);
            await expect(onRampFromUnauthorized.updateMinSubscriptionAmount(0)).revertedWithCustomError(
                onRamp,
                'AccessControlUnauthorizedAccount',
            );
        });

        it('Should update the minimum subscription amount', async function () {
            const { onRamp } = await loadFixture(deployOnRampAllowance);
            await expect(onRamp.updateMinSubscriptionAmount(1))
                .emit(onRamp, 'MinSubscriptionAmountUpdated')
                .withArgs(0, 1);
            expect(await onRamp.minSubscriptionAmount()).to.equal(1);
        });
    });

    describe('Set bridge params', function () {
        it('Should fail when trying to set bridge params with unauthorized wallet', async function () {
            const { onRamp, unknownWallet } = await loadFixture(deployOnRampAllowance);
            const onRampFromUnauthorized = await onRamp.connect(unknownWallet);
            await expect(onRampFromUnauthorized.updateBridgeParams(1, ethers.ZeroAddress)).revertedWithCustomError(
                onRamp,
                'AccessControlUnauthorizedAccount',
            );
        });

        it('Should update set bridge params', async function () {
            const { onRamp } = await loadFixture(deployOnRampAllowance);
            await expect(onRamp.updateBridgeParams(1, ethers.ZeroAddress))
                .emit(onRamp, 'BridgeParamsUpdated')
                .withArgs(1, ethers.ZeroAddress);
            expect(await onRamp.bridgeChainId()).to.equal(1);
            expect(await onRamp.USDCBridge()).to.equal(ethers.ZeroAddress);
        });
    });

    describe('Custodian wallet and fee manager', function () {
        it('Should update the custodian wallet and emit CustodianWalletUpdated', async function () {
            const { onRamp, custodianWallet, unknownWallet } = await loadFixture(deployOnRampAllowance);
            await expect(onRamp.updateCustodianWallet(unknownWallet.address))
                .emit(onRamp, 'CustodianWalletUpdated')
                .withArgs(custodianWallet.address, unknownWallet.address);
            expect(await onRamp.custodianWallet()).to.equal(unknownWallet.address);
        });

        it('Should fail when updating the custodian wallet to the zero address', async function () {
            const { onRamp } = await loadFixture(deployOnRampAllowance);
            await expect(onRamp.updateCustodianWallet(ethers.ZeroAddress)).revertedWithCustomError(
                onRamp,
                'NonZeroAddressError',
            );
        });

        it('Should fail when updating the custodian wallet from an unauthorized wallet', async function () {
            const { onRamp, unknownWallet } = await loadFixture(deployOnRampAllowance);
            await expect(
                (onRamp.connect(unknownWallet) as Contract).updateCustodianWallet(unknownWallet.address),
            ).revertedWithCustomError(onRamp, 'AccessControlUnauthorizedAccount');
        });

        it('Should update the fee manager and emit FeeManagerUpdated', async function () {
            const { onRamp, unknownWallet } = await loadFixture(deployOnRampAllowance);
            const oldFeeManager = await onRamp.feeManager();
            const newFeeManager = await hre.ethers.deployContract('MockFeeManager', [unknownWallet.address]);
            await expect(onRamp.updateFeeManager(await newFeeManager.getAddress()))
                .emit(onRamp, 'FeeManagerUpdated')
                .withArgs(oldFeeManager, await newFeeManager.getAddress());
            expect(await onRamp.feeManager()).to.equal(await newFeeManager.getAddress());
        });

        it('Should fail when updating the fee manager to the zero address', async function () {
            const { onRamp } = await loadFixture(deployOnRampAllowance);
            await expect(onRamp.updateFeeManager(ethers.ZeroAddress)).revertedWithCustomError(
                onRamp,
                'NonZeroAddressError',
            );
        });

        it('Should fail when updating the fee manager from an unauthorized wallet', async function () {
            const { onRamp, unknownWallet } = await loadFixture(deployOnRampAllowance);
            await expect(
                (onRamp.connect(unknownWallet) as Contract).updateFeeManager(unknownWallet.address),
            ).revertedWithCustomError(onRamp, 'AccessControlUnauthorizedAccount');
        });
    });

    describe('Toggle investor headless methods', function () {
        it('Should fail when trying to toggle investor headless methods from unauthorized wallet', async function () {
            const { onRamp, unknownWallet } = await loadFixture(deployOnRampAllowance);
            const onRampFromUnauthorized = await onRamp.connect(unknownWallet);
            await expect(onRampFromUnauthorized.toggleInvestorSubscription(true)).revertedWithCustomError(
                onRamp,
                'AccessControlUnauthorizedAccount',
            );
        });

        it('Should fail when trying to investor headless methods with same value', async function () {
            const { onRamp } = await loadFixture(deployOnRampAllowance);
            expect(await onRamp.investorSubscriptionEnabled()).to.equal(false);
            await expect(onRamp.toggleInvestorSubscription(false)).revertedWithCustomError(onRamp, 'SameValueError');
        });

        it('Should toggle investor headless methods', async function () {
            const { onRamp } = await loadFixture(deployOnRampAllowance);
            expect(await onRamp.investorSubscriptionEnabled()).to.equal(false);
            await expect(onRamp.toggleInvestorSubscription(true))
                .emit(onRamp, 'InvestorSubscriptionUpdated')
                .withArgs(true);
            expect(await onRamp.investorSubscriptionEnabled()).to.equal(true);
        });
    });

    describe('Toggle tow step transfer', function () {
        it('Should fail when trying to toggle two step transfer from unauthorized wallet', async function () {
            const { onRamp, unknownWallet } = await loadFixture(deployOnRampAllowance);
            const onRampFromUnauthorized = await onRamp.connect(unknownWallet);
            await expect(onRampFromUnauthorized.toggleTwoStepTransfer(true)).revertedWithCustomError(
                onRamp,
                'AccessControlUnauthorizedAccount',
            );
        });

        it('Should fail when trying to toggle two step transfer with same value', async function () {
            const { onRamp } = await loadFixture(deployOnRampAllowance);
            expect(await onRamp.twoStepTransfer()).to.equal(false);
            await expect(onRamp.toggleTwoStepTransfer(false)).revertedWithCustomError(onRamp, 'SameValueError');
        });

        it('Should toggle two step transfer', async function () {
            const { onRamp } = await loadFixture(deployOnRampAllowance);
            expect(await onRamp.twoStepTransfer()).to.equal(false);
            await expect(onRamp.toggleTwoStepTransfer(true)).emit(onRamp, 'TwoStepTransferUpdated').withArgs(true);
            expect(await onRamp.twoStepTransfer()).to.equal(true);
        });
    });

    describe('Subscribe Operations', function () {
        describe('Subscribe method', function () {
            it('Should fail to subscribe if contract is paused', async function () {
                const { onRamp, unknownWallet } = await loadFixture(deployOnRampAllowance);
                await onRamp.pause();
                expect(await onRamp.paused()).to.equal(true);
                await expect(
                    onRamp.subscribe('', unknownWallet, 'US', [], [], [], 0, 0, 0, HASH),
                ).revertedWithCustomError(onRamp, 'EnforcedPause');
            });

            it('Should fail to subscribe if caller is not on ramp', async function () {
                const { onRamp, unknownWallet } = await loadFixture(deployOnRampAllowance);
                await expect(
                    onRamp.subscribe('', unknownWallet, 'US', [], [], [], 0, 0, 0, HASH),
                ).revertedWithCustomError(onRamp, 'OnlySecuritizeOnRampError');
            });

            describe('EIP712 data encode execution', function () {
                let onRamp: Contract,
                    mockTrustService: Contract,
                    usdcMock: Contract,
                    dsTokenMock: Contract,
                    assetProvider: Contract;
                let unknownWallet: HardhatEthersSigner,
                    eip712Signer: HardhatEthersSigner,
                    assetProviderWallet: HardhatEthersSigner;
                let custodianWallet: HardhatEthersSigner, feeCollector: HardhatEthersSigner;
                let blockNumber: number;
                beforeEach(async function () {
                    ({
                        onRamp,
                        mockTrustService,
                        usdcMock,
                        unknownWallet,
                        eip712Signer,
                        dsTokenMock,
                        assetProvider,
                        assetProviderWallet,
                        custodianWallet,
                        feeCollector,
                    } = await loadFixture(deployOnRampAllowance));
                    const block = await hre.ethers.provider.getBlock('latest');
                    blockNumber = block?.number || 0;
                });

                it('Should fail - eip712 signer has no permissions', async function () {
                    await mockTrustService.setRole(await eip712Signer.getAddress(), 0);
                    const subscribeParams = ['1', await unknownWallet.getAddress(), 'US', [], [], [], 0, 1e6, 0, HASH];
                    const txData = await buildTypedData(onRamp, subscribeParams);
                    const signature = await eip712OnRamp(eip712Signer, await onRamp.getAddress(), txData);
                    await expect(onRamp.executePreApprovedTransaction(signature, txData)).revertedWithCustomError(
                        onRamp,
                        'InvalidEIP712SignatureError',
                    );
                });

                it('Should fail - destination is the asset provider', async function () {
                    await dsTokenMock.issueTokens(assetProviderWallet, 1e6);
                    const dsTokenFromAssetProviderWallet = dsTokenMock.connect(assetProviderWallet) as Contract;
                    await dsTokenFromAssetProviderWallet.approve(assetProvider, 1e6);
                    const txData = {
                        senderInvestor: '1',
                        destination: await assetProvider.getAddress(),
                        data: assetProvider.interface.encodeFunctionData('supplyTo', [
                            await unknownWallet.getAddress(),
                            1e6,
                        ]),
                        nonce: await onRamp.nonceByInvestor('1'),
                    };
                    const signature = await eip712OnRamp(eip712Signer, await onRamp.getAddress(), txData);
                    await expect(onRamp.executePreApprovedTransaction(signature, txData)).revertedWithCustomError(
                        onRamp,
                        'InvalidDestinationError',
                    );
                    expect(await dsTokenMock.balanceOf(unknownWallet)).to.equal(0);
                    expect(await dsTokenMock.balanceOf(assetProviderWallet)).to.equal(1e6);
                    expect(await onRamp.nonceByInvestor('1')).to.equal(0);
                });

                it('Should fail - destination is the liquidity token', async function () {
                    await usdcMock.mint(unknownWallet, 1e6);
                    const liquidityFromInvestor = usdcMock.connect(unknownWallet) as Contract;
                    await liquidityFromInvestor.approve(onRamp, 1e6);
                    const txData = {
                        senderInvestor: '1',
                        destination: await usdcMock.getAddress(),
                        data: usdcMock.interface.encodeFunctionData('transferFrom', [
                            await unknownWallet.getAddress(),
                            await eip712Signer.getAddress(),
                            1e6,
                        ]),
                        nonce: await onRamp.nonceByInvestor('1'),
                    };
                    const signature = await eip712OnRamp(eip712Signer, await onRamp.getAddress(), txData);
                    await expect(onRamp.executePreApprovedTransaction(signature, txData)).revertedWithCustomError(
                        onRamp,
                        'InvalidDestinationError',
                    );
                    expect(await usdcMock.balanceOf(unknownWallet)).to.equal(1e6);
                    expect(await usdcMock.balanceOf(eip712Signer)).to.equal(0);
                    expect(await onRamp.nonceByInvestor('1')).to.equal(0);
                });

                it('Should fail - data does not target subscribe', async function () {
                    const txData = {
                        senderInvestor: '1',
                        destination: await onRamp.getAddress(),
                        data: onRamp.interface.encodeFunctionData('updateMinSubscriptionAmount', [1e6]),
                        nonce: await onRamp.nonceByInvestor('1'),
                    };
                    const signature = await eip712OnRamp(eip712Signer, await onRamp.getAddress(), txData);
                    await expect(onRamp.executePreApprovedTransaction(signature, txData)).revertedWithCustomError(
                        onRamp,
                        'InvalidFunctionSelectorError',
                    );
                    expect(await onRamp.minSubscriptionAmount()).to.equal(0);
                    expect(await onRamp.nonceByInvestor('1')).to.equal(0);
                });

                it('Should fail - data is shorter than a function selector', async function () {
                    for (const data of ['0x', '0x123456']) {
                        const txData = {
                            senderInvestor: '1',
                            destination: await onRamp.getAddress(),
                            data,
                            nonce: await onRamp.nonceByInvestor('1'),
                        };
                        const signature = await eip712OnRamp(eip712Signer, await onRamp.getAddress(), txData);
                        await expect(onRamp.executePreApprovedTransaction(signature, txData)).revertedWithCustomError(
                            onRamp,
                            'InvalidFunctionSelectorError',
                        );
                    }
                });

                it('Should fail - tx data corrupted', async function () {
                    await mockTrustService.setRole(await eip712Signer.getAddress(), 0);
                    const subscribeParams = ['1', await unknownWallet.getAddress(), 'US', [], [], [], 0, 1e6, 0, HASH];
                    const txData = await buildTypedData(onRamp, subscribeParams);
                    txData.nonce = 2;
                    const signature = await eip712OnRamp(eip712Signer, await onRamp.getAddress(), txData);
                    await expect(onRamp.executePreApprovedTransaction(signature, txData)).revertedWithCustomError(
                        onRamp,
                        'InvalidEIP712SignatureError',
                    );
                });

                it('Should fail if usdc amount is lower than minSubscriptionAmount', async function () {
                    const subscribeParams = ['1', await unknownWallet.getAddress(), 'US', [], [], [], 0, 1e6, 0, HASH];
                    const txData = await buildTypedData(onRamp, subscribeParams);
                    await onRamp.updateMinSubscriptionAmount(2e6);
                    const signature = await eip712OnRamp(eip712Signer, await onRamp.getAddress(), txData);
                    await expect(onRamp.executePreApprovedTransaction(signature, txData)).revertedWithCustomError(
                        onRamp,
                        'MinSubscriptionAmountError',
                    );
                });

                it('Should fail - block limit expires', async function () {
                    const subscribeParams = ['1', await unknownWallet.getAddress(), 'US', [], [], [], 0, 1e6, 0, HASH];
                    const txData = await buildTypedData(onRamp, subscribeParams);
                    const signature = await eip712OnRamp(eip712Signer, await onRamp.getAddress(), txData);
                    await expect(onRamp.executePreApprovedTransaction(signature, txData)).revertedWithCustomError(
                        onRamp,
                        'TransactionTooOldError',
                    );
                });

                it('Should not allow replay attack', async function () {
                    // Setup initial balances and approvals for multiple transactions
                    await usdcMock.mint(unknownWallet, 2e6); // Mint 2M USDC for two transactions
                    await dsTokenMock.issueTokens(assetProviderWallet, 2e6); // Issue 2e6 DS tokens
                    const liquidityFromInvestor = usdcMock.connect(unknownWallet) as Contract;
                    await liquidityFromInvestor.approve(onRamp, 2e6); // Approve 2 USDC
                    const dsTokenFromAssetProviderWallet = dsTokenMock.connect(assetProviderWallet) as Contract;
                    await dsTokenFromAssetProviderWallet.approve(assetProvider, 2e6); // Approve 2e6 DS tokens
                    const [calculatedDSTokenAmount, rate, fee] = await onRamp.calculateDsTokenAmount(1e6);
                    // Create first transaction with nonce 0
                    const subscribeParams = [
                        '1',
                        await unknownWallet.getAddress(),
                        'US',
                        [],
                        [],
                        [],
                        980000,
                        1e6,
                        blockNumber + 10,
                        HASH,
                    ];
                    const txData = await buildTypedData(onRamp, subscribeParams);
                    const signature = await eip712OnRamp(eip712Signer, await onRamp.getAddress(), txData);
                    // Verify initial nonce is 0
                    expect(await onRamp.nonceByInvestor('1')).to.equal(0);
                    // Execute first transaction successfully
                    await expect(onRamp.executePreApprovedTransaction(signature, txData))
                      .emit(onRamp, 'Swap')
                      .withArgs(onRamp, calculatedDSTokenAmount, 1e6, unknownWallet, rate ,fee, usdcMock);
                    // Verify nonce is now 1 after first transaction
                    expect(await onRamp.nonceByInvestor('1')).to.equal(1);
                    // Verify first transaction effects
                    expect(await dsTokenMock.balanceOf(unknownWallet)).to.equal(calculatedDSTokenAmount);
                    expect(await usdcMock.balanceOf(unknownWallet)).to.equal(1e6); // 1e6 remaining
                    // Execution fail because nonce is 1 now
                    await expect(onRamp.executePreApprovedTransaction(signature, txData)).revertedWithCustomError(
                      onRamp,
                      'InvalidEIP712SignatureError',
                    );
                    expect(await onRamp.nonceByInvestor('1')).to.equal(1);
                });

                describe('Pending payloads and investor nonce', function () {
                    const fund = async (amount: number) => {
                        await usdcMock.mint(unknownWallet, amount);
                        await dsTokenMock.issueTokens(assetProviderWallet, amount);
                        await (usdcMock.connect(unknownWallet) as Contract).approve(onRamp, amount);
                        await (dsTokenMock.connect(assetProviderWallet) as Contract).approve(assetProvider, amount);
                    };
                    const params = async (investorId = '1', liquidity = 1e6) => [
                        investorId,
                        await unknownWallet.getAddress(),
                        'US',
                        [],
                        [],
                        [],
                        0,
                        liquidity,
                        blockNumber + 100,
                        HASH,
                    ];
                    const sign = async (subscribeParams: unknown[]) => {
                        const txData = await buildTypedData(onRamp, subscribeParams);
                        const signature = await eip712OnRamp(eip712Signer, await onRamp.getAddress(), txData);
                        return { txData, signature };
                    };

                    it('Should fail when the investor id in the subscribe data differs from senderInvestor', async function () {
                        await fund(1e6);
                        // Signed for senderInvestor '1' but the payload writes to investor '2'
                        const { txData, signature } = await sign(await params('2'));
                        await expect(onRamp.executePreApprovedTransaction(signature, txData)).revertedWithCustomError(
                            onRamp,
                            'InvestorIdMismatchError',
                        );
                        expect(await onRamp.nonceByInvestor('1')).to.equal(0);
                        expect(await onRamp.nonceByInvestor('2')).to.equal(0);
                    });

                    it('Should invalidate the other pending payloads when one signed with the same nonce executes', async function () {
                        await fund(3e6);
                        // The backend signs every payload with the current on-chain nonce
                        const first = await sign(await params('1', 1e6));
                        const second = await sign(await params('1', 2e6));
                        expect(first.txData.nonce).to.equal(second.txData.nonce);

                        await expect(onRamp.executePreApprovedTransaction(second.signature, second.txData)).emit(onRamp, 'Swap');
                        await expect(
                            onRamp.executePreApprovedTransaction(first.signature, first.txData),
                        ).revertedWithCustomError(onRamp, 'InvalidEIP712SignatureError');
                    });

                    it('Should not block a new payload when a previous one can no longer execute', async function () {
                        await fund(1e6);
                        const expired = await sign([...(await params()).slice(0, 8), blockNumber, HASH]);
                        await expect(
                            onRamp.executePreApprovedTransaction(expired.signature, expired.txData),
                        ).revertedWithCustomError(onRamp, 'TransactionTooOldError');
                        expect(await onRamp.nonceByInvestor('1')).to.equal(0);

                        const fresh = await sign(await params());
                        await expect(onRamp.executePreApprovedTransaction(fresh.signature, fresh.txData)).emit(onRamp, 'Swap');
                        expect(await onRamp.nonceByInvestor('1')).to.equal(1);
                    });

                    it('Should let the admin advance the nonce and invalidate a pending payload', async function () {
                        await fund(1e6);
                        const [admin] = await hre.ethers.getSigners();
                        const pending = await sign(await params());

                        await expect(onRamp.advanceInvestorNonce('1', 1))
                            .emit(onRamp, 'InvestorNonceAdvanced')
                            .withArgs('1', 0, 1, admin.address);
                        expect(await onRamp.nonceByInvestor('1')).to.equal(1);

                        await expect(
                            onRamp.executePreApprovedTransaction(pending.signature, pending.txData),
                        ).revertedWithCustomError(onRamp, 'InvalidEIP712SignatureError');

                        // A payload signed after the advance uses the new nonce and executes
                        const fresh = await sign(await params());
                        expect(fresh.txData.nonce).to.equal(1);
                        await expect(onRamp.executePreApprovedTransaction(fresh.signature, fresh.txData)).emit(onRamp, 'Swap');
                        expect(await onRamp.nonceByInvestor('1')).to.equal(2);
                    });

                    it('Should let a DS ISSUER or EXCHANGE advance the nonce', async function () {
                        const fromSigner = onRamp.connect(eip712Signer) as Contract;
                        // EXCHANGE (set by the fixture)
                        await expect(fromSigner.advanceInvestorNonce('1', 5))
                            .emit(onRamp, 'InvestorNonceAdvanced')
                            .withArgs('1', 0, 5, eip712Signer.address);
                        // ISSUER
                        await mockTrustService.setRole(await eip712Signer.getAddress(), 2);
                        await fromSigner.advanceInvestorNonce('1', 6);
                        expect(await onRamp.nonceByInvestor('1')).to.equal(6);
                        expect(await onRamp.nonceByInvestor('2')).to.equal(0);
                    });

                    it('Should fail to advance the nonce without the admin or a signer role', async function () {
                        await expect(
                            (onRamp.connect(unknownWallet) as Contract).advanceInvestorNonce('1', 1),
                        ).revertedWithCustomError(onRamp, 'UnauthorizedNonceAdvanceError');
                        // DS MASTER is not a pre-approval signer role
                        await mockTrustService.setRole(await unknownWallet.getAddress(), 1);
                        await expect(
                            (onRamp.connect(unknownWallet) as Contract).advanceInvestorNonce('1', 1),
                        ).revertedWithCustomError(onRamp, 'UnauthorizedNonceAdvanceError');
                    });

                    it('Should fail to advance the nonce to a value that is not greater than the current one', async function () {
                        await onRamp.advanceInvestorNonce('1', 3);
                        await expect(onRamp.advanceInvestorNonce('1', 3)).revertedWithCustomError(onRamp, 'InvalidNonceError');
                        await expect(onRamp.advanceInvestorNonce('1', 2)).revertedWithCustomError(onRamp, 'InvalidNonceError');
                        await expect(onRamp.advanceInvestorNonce('2', 0)).revertedWithCustomError(onRamp, 'InvalidNonceError');
                    });

                    it('Should advance the nonce while the on-ramp is paused', async function () {
                        await onRamp.pause();
                        await onRamp.advanceInvestorNonce('1', 1);
                        expect(await onRamp.nonceByInvestor('1')).to.equal(1);
                    });
                });

                it('Should fail - slippage error', async function () {
                    const subscribeParams = [
                        '1',
                        await unknownWallet.getAddress(),
                        'US',
                        [],
                        [],
                        [],
                        2e6,
                        1e6,
                        blockNumber + 1,
                        HASH,
                    ];
                    const txData = await buildTypedData(onRamp, subscribeParams);
                    const signature = await eip712OnRamp(eip712Signer, await onRamp.getAddress(), txData);
                    await expect(onRamp.executePreApprovedTransaction(signature, txData)).revertedWithCustomError(
                        onRamp,
                        'SlippageControlError',
                    );
                });

                it('Should fail - investor with insufficient liquidity', async function () {
                    const subscribeParams = [
                        '1',
                        await unknownWallet.getAddress(),
                        'US',
                        [],
                        [],
                        [],
                        980000,
                        1e6,
                        blockNumber + 1,
                        HASH,
                    ];
                    const txData = await buildTypedData(onRamp, subscribeParams);
                    const signature = await eip712OnRamp(eip712Signer, await onRamp.getAddress(), txData);
                    await expect(onRamp.executePreApprovedTransaction(signature, txData)).revertedWithCustomError(
                        onRamp,
                        'InsufficientERC20BalanceError',
                    );
                });

                it('Should fail - investor insufficient allowance', async function () {
                    await usdcMock.mint(unknownWallet, 1e6);
                    const subscribeParams = [
                        '1',
                        await unknownWallet.getAddress(),
                        'US',
                        [],
                        [],
                        [],
                        980000,
                        1e6,
                        blockNumber + 10,
                        HASH,
                    ];
                    const txData = await buildTypedData(onRamp, subscribeParams);
                    const signature = await eip712OnRamp(eip712Signer, await onRamp.getAddress(), txData);
                    await expect(onRamp.executePreApprovedTransaction(signature, txData)).revertedWithCustomError(
                        usdcMock,
                        'ERC20InsufficientAllowance',
                    );
                });

                it('Should fail - allowance asset provider - insufficient allowance', async function () {
                    await usdcMock.mint(unknownWallet, 10e6);

                    const liquidityFromInvestor = usdcMock.connect(unknownWallet) as Contract;
                    await liquidityFromInvestor.approve(onRamp, 1e6);

                    const subscribeParams = [
                        '1',
                        await unknownWallet.getAddress(),
                        'US',
                        [],
                        [],
                        [],
                        980000,
                        1e6,
                        blockNumber + 10,
                        HASH,
                    ];
                    const txData = await buildTypedData(onRamp, subscribeParams);
                    const signature = await eip712OnRamp(eip712Signer, await onRamp.getAddress(), txData);
                    await expect(onRamp.executePreApprovedTransaction(signature, txData)).revertedWithCustomError(
                        dsTokenMock,
                        'ERC20InsufficientAllowance',
                    );
                });

                it('Should fail - allowance asset provider - insufficient balance', async function () {
                    await usdcMock.mint(unknownWallet, 10e6);

                    const liquidityFromInvestor = usdcMock.connect(unknownWallet) as Contract;
                    await liquidityFromInvestor.approve(onRamp, 1e6);

                    const dsTokenFromAssetProviderWallet = dsTokenMock.connect(assetProviderWallet) as Contract;
                    await dsTokenFromAssetProviderWallet.approve(assetProvider, 1e6);

                    const subscribeParams = [
                        '1',
                        await unknownWallet.getAddress(),
                        'US',
                        [],
                        [],
                        [],
                        980000,
                        1e6,
                        blockNumber + 10,
                        HASH,
                    ];
                    const txData = await buildTypedData(onRamp, subscribeParams);
                    const signature = await eip712OnRamp(eip712Signer, await onRamp.getAddress(), txData);
                    await expect(onRamp.executePreApprovedTransaction(signature, txData)).revertedWithCustomError(
                        dsTokenMock,
                        'ERC20InsufficientBalance',
                    );
                });

                it('Should subscribe successfully - allowance asset provider - one step transfer', async function () {
                    await usdcMock.mint(unknownWallet, 1e6);
                    await dsTokenMock.issueTokens(assetProviderWallet, 1e6);

                    const liquidityFromInvestor = usdcMock.connect(unknownWallet) as Contract;
                    await liquidityFromInvestor.approve(onRamp, 1e6);

                    const [dsTokenAmount, rate, fee] = await onRamp.calculateDsTokenAmount(1e6);

                    const dsTokenFromAssetProviderWallet = dsTokenMock.connect(assetProviderWallet) as Contract;
                    await dsTokenFromAssetProviderWallet.approve(assetProvider, 1e6);

                    const subscribeParams = [
                        '1',
                        await unknownWallet.getAddress(),
                        'US',
                        [],
                        [],
                        [],
                        980000,
                        1e6,
                        blockNumber + 10,
                        HASH,
                    ];
                    const txData = await buildTypedData(onRamp, subscribeParams);
                    const signature = await eip712OnRamp(eip712Signer, await onRamp.getAddress(), txData);

                    await expect(onRamp.executePreApprovedTransaction(signature, txData))
                        .emit(onRamp, 'Swap')
                        .withArgs(onRamp, dsTokenAmount, 1e6, unknownWallet, rate, fee, usdcMock)
                        .emit(onRamp, 'DocumentSigned')
                        .withArgs(unknownWallet, HASH);
                    expect(await usdcMock.balanceOf(unknownWallet)).to.equal(0);
                    expect(await dsTokenMock.balanceOf(unknownWallet)).to.equal(dsTokenAmount);
                    // custodian wallet
                    expect(await usdcMock.balanceOf(custodianWallet)).to.equal(980000);
                    // fee collector
                    expect(await usdcMock.balanceOf(feeCollector)).to.equal(1e6 - Number(dsTokenAmount));
                    // asset provider wallet
                    expect(await dsTokenMock.balanceOf(assetProviderWallet)).to.equal(
                        1e6 - Number(dsTokenAmount),
                    );
                });

                it('Should route liquidity to the updated custodian wallet and fee collector', async function () {
                    const [, , , , , , newCustodian, newFeeCollector] = await hre.ethers.getSigners();
                    const newFeeManager = await hre.ethers.deployContract('MockFeeManager', [newFeeCollector.address]);
                    await onRamp.updateCustodianWallet(newCustodian.address);
                    await onRamp.updateFeeManager(await newFeeManager.getAddress());

                    await usdcMock.mint(unknownWallet, 1e6);
                    await dsTokenMock.issueTokens(assetProviderWallet, 1e6);
                    await (usdcMock.connect(unknownWallet) as Contract).approve(onRamp, 1e6);
                    await (dsTokenMock.connect(assetProviderWallet) as Contract).approve(assetProvider, 1e6);

                    const subscribeParams = [
                        '1',
                        await unknownWallet.getAddress(),
                        'US',
                        [],
                        [],
                        [],
                        980000,
                        1e6,
                        blockNumber + 10,
                        HASH,
                    ];
                    const txData = await buildTypedData(onRamp, subscribeParams);
                    const signature = await eip712OnRamp(eip712Signer, await onRamp.getAddress(), txData);
                    await onRamp.executePreApprovedTransaction(signature, txData);

                    expect(await usdcMock.balanceOf(newCustodian)).to.equal(980000);
                    expect(await usdcMock.balanceOf(newFeeCollector)).to.equal(20000);
                    expect(await usdcMock.balanceOf(custodianWallet)).to.equal(0);
                    expect(await usdcMock.balanceOf(feeCollector)).to.equal(0);
                });

                it('Should subscribe successfully - allowance asset provider - two step transfer', async function () {
                    await usdcMock.mint(unknownWallet, 1e6);
                    await dsTokenMock.issueTokens(assetProviderWallet, 1e6);

                    const liquidityFromInvestor = usdcMock.connect(unknownWallet) as Contract;
                    await liquidityFromInvestor.approve(onRamp, 1e6);

                    const [dsTokenAmount, rate, fee] = await onRamp.calculateDsTokenAmount(1e6);

                    const dsTokenFromAssetProviderWallet = dsTokenMock.connect(assetProviderWallet) as Contract;
                    await dsTokenFromAssetProviderWallet.approve(assetProvider, 1e6);

                    // activate two step
                    await onRamp.toggleTwoStepTransfer(true);

                    const subscribeParams = [
                        '1',
                        await unknownWallet.getAddress(),
                        'US',
                        [],
                        [],
                        [],
                        980000,
                        1e6,
                        blockNumber + 10,
                        HASH,
                    ];
                    const txData = await buildTypedData(onRamp, subscribeParams);
                    const signature = await eip712OnRamp(eip712Signer, await onRamp.getAddress(), txData);

                    await expect(onRamp.executePreApprovedTransaction(signature, txData))
                        .emit(onRamp, 'Swap')
                        .withArgs(onRamp, dsTokenAmount, 1e6, unknownWallet, rate, fee, usdcMock)
                        .emit(onRamp, 'DocumentSigned')
                        .withArgs(unknownWallet, HASH);
                    expect(await usdcMock.balanceOf(unknownWallet)).to.equal(0);
                    expect(await dsTokenMock.balanceOf(unknownWallet)).to.equal(dsTokenAmount);
                    // custodian wallet
                    expect(await usdcMock.balanceOf(custodianWallet)).to.equal(980000);
                    // fee collector
                    expect(await usdcMock.balanceOf(feeCollector)).to.equal(1e6 - Number(dsTokenAmount));
                    // asset provider wallet
                    expect(await dsTokenMock.balanceOf(assetProviderWallet)).to.equal(
                        1e6 - Number(dsTokenAmount),
                    );
                });

                it('Should subscribe successfully - minting asset provider - one step transfer', async function () {
                    ({
                        onRamp,
                        mockTrustService,
                        usdcMock,
                        unknownWallet,
                        eip712Signer,
                        dsTokenMock,
                        assetProvider,
                        custodianWallet,
                        feeCollector,
                    } = await loadFixture(deployOnRampMinting));

                    await usdcMock.mint(unknownWallet, 1e6);

                    const liquidityFromInvestor = usdcMock.connect(unknownWallet) as Contract;
                    await liquidityFromInvestor.approve(onRamp, 1e6);

                    const [dsTokenAmount, rate, fee] = await onRamp.calculateDsTokenAmount(1e6);

                    const subscribeParams = [
                        '1',
                        await unknownWallet.getAddress(),
                        'US',
                        [],
                        [],
                        [],
                        980000,
                        1e6,
                        blockNumber + 20,
                        HASH,
                    ];
                    const txData = await buildTypedData(onRamp, subscribeParams);
                    const signature = await eip712OnRamp(eip712Signer, await onRamp.getAddress(), txData);

                    await expect(onRamp.executePreApprovedTransaction(signature, txData))
                        .emit(onRamp, 'Swap')
                        .withArgs(onRamp, dsTokenAmount, 1e6, unknownWallet, rate, fee, usdcMock)
                        .emit(onRamp, 'DocumentSigned')
                        .withArgs(unknownWallet, HASH);
                    expect(await usdcMock.balanceOf(unknownWallet)).to.equal(0);
                    expect(await dsTokenMock.balanceOf(unknownWallet)).to.equal(dsTokenAmount);
                    // custodian wallet
                    expect(await usdcMock.balanceOf(custodianWallet)).to.equal(980000);
                    // fee collector
                    expect(await usdcMock.balanceOf(feeCollector)).to.equal(1e6 - Number(dsTokenAmount));
                });

                it('Should subscribe successfully - minting asset provider - two step transfer', async function () {
                    ({
                        onRamp,
                        mockTrustService,
                        usdcMock,
                        unknownWallet,
                        eip712Signer,
                        dsTokenMock,
                        assetProvider,
                        custodianWallet,
                        feeCollector,
                    } = await loadFixture(deployOnRampMinting));

                    await usdcMock.mint(unknownWallet, 1e6);

                    const liquidityFromInvestor = usdcMock.connect(unknownWallet) as Contract;
                    await liquidityFromInvestor.approve(onRamp, 1e6);

                    const [dsTokenAmount, rate, fee] = await onRamp.calculateDsTokenAmount(1e6);

                    // activate two step for minting provider
                    await onRamp.toggleTwoStepTransfer(true);

                    const subscribeParams = [
                        '1',
                        await unknownWallet.getAddress(),
                        'US',
                        [],
                        [],
                        [],
                        980000,
                        1e6,
                        blockNumber + 20,
                        HASH,
                    ];
                    const txData = await buildTypedData(onRamp, subscribeParams);
                    const signature = await eip712OnRamp(eip712Signer, await onRamp.getAddress(), txData);

                    await expect(onRamp.executePreApprovedTransaction(signature, txData))
                        .emit(onRamp, 'Swap')
                        .withArgs(onRamp, dsTokenAmount, 1e6, unknownWallet, rate, fee, usdcMock)
                        .emit(onRamp, 'DocumentSigned')
                        .withArgs(unknownWallet, HASH);
                    expect(await usdcMock.balanceOf(unknownWallet)).to.equal(0);
                    expect(await dsTokenMock.balanceOf(unknownWallet)).to.equal(dsTokenAmount);
                    // custodian wallet
                    expect(await usdcMock.balanceOf(custodianWallet)).to.equal(980000);
                    // fee collector
                    expect(await usdcMock.balanceOf(feeCollector)).to.equal(1e6 - Number(dsTokenAmount));
                });
            });
        });
        describe('Swap method', function () {
            it('Should fail to swap if contract is paused', async function () {
                const { onRamp } = await loadFixture(deployOnRampAllowance);
                await onRamp.pause();
                expect(await onRamp.paused()).to.equal(true);
                await expect(onRamp.swap(0, 0)).revertedWithCustomError(onRamp, 'EnforcedPause');
            });

            it('Should fail if the investor is not registered', async function () {
                const { onRamp } = await loadFixture(deployOnRampAllowance);
                await expect(onRamp.swap(0, 0)).revertedWithCustomError(onRamp, 'InvestorNotRegisteredError');
            });

            it('Should fail if the headless method is disabled', async function () {
                const { onRamp, mockRegistryService, owner } = await loadFixture(deployOnRampAllowance);
                await mockRegistryService.addWallet(owner);
                await expect(onRamp.swap(0, 0)).revertedWithCustomError(onRamp, 'InvestorSubscriptionDisabledError');
            });

            it('Should fail if usdc amount is lower than minSubscriptionAmount', async function () {
                const { onRamp, mockRegistryService, owner } = await loadFixture(deployOnRampAllowance);
                await mockRegistryService.addWallet(owner);
                await onRamp.toggleInvestorSubscription(true);
                await onRamp.updateMinSubscriptionAmount(2e6);
                await expect(onRamp.swap(1e6, 1e6)).revertedWithCustomError(onRamp, 'MinSubscriptionAmountError');
            });

            it('Should fail - slipagge error', async function () {
                const { onRamp, mockRegistryService, owner } = await loadFixture(deployOnRampAllowance);
                await mockRegistryService.addWallet(owner);
                await onRamp.toggleInvestorSubscription(true);
                await expect(onRamp.swap(1e6, 1e6)).revertedWithCustomError(onRamp, 'SlippageControlError');
            });

            it('Should fail - investor insufficient balance', async function () {
                const { onRamp, mockRegistryService, owner } = await loadFixture(deployOnRampAllowance);
                await mockRegistryService.addWallet(owner);
                await onRamp.toggleInvestorSubscription(true);
                const [dsTokenAmount] = await onRamp.calculateDsTokenAmount(1e6);
                await expect(onRamp.swap(1e6, dsTokenAmount)).revertedWithCustomError(
                    onRamp,
                    'InsufficientERC20BalanceError',
                );
            });

            it('Should fail - investor insufficient allowance', async function () {
                const { onRamp, mockRegistryService, owner, usdcMock } = await loadFixture(deployOnRampAllowance);
                await usdcMock.mint(owner, 1e6);
                await mockRegistryService.addWallet(owner);
                await onRamp.toggleInvestorSubscription(true);
                const [dsTokenAmount] = await onRamp.calculateDsTokenAmount(1e6);
                await expect(onRamp.swap(1e6, dsTokenAmount)).revertedWithCustomError(
                    usdcMock,
                    'ERC20InsufficientAllowance',
                );
            });

            it('Should fail - allowance asset provider - insufficient provider wallet allowance', async function () {
                const { onRamp, mockRegistryService, owner, usdcMock, dsTokenMock } =
                    await loadFixture(deployOnRampAllowance);
                await usdcMock.mint(owner, 1e6);
                await usdcMock.approve(onRamp, 1e6);
                await mockRegistryService.addWallet(owner);
                await onRamp.toggleInvestorSubscription(true);
                const [dsTokenAmount] = await onRamp.calculateDsTokenAmount(1e6);
                await expect(onRamp.swap(1e6, dsTokenAmount)).revertedWithCustomError(
                    dsTokenMock,
                    'ERC20InsufficientAllowance',
                );
            });

            it('Should fail - allowance asset provider - insufficient provider wallet balance', async function () {
                const {
                    onRamp,
                    mockRegistryService,
                    owner,
                    usdcMock,
                    dsTokenMock,
                    assetProviderWallet,
                    assetProvider,
                } = await loadFixture(deployOnRampAllowance);
                await usdcMock.mint(owner, 1e6);
                await usdcMock.approve(onRamp, 1e6);

                const dsTokenFromAssetProviderWallet = dsTokenMock.connect(assetProviderWallet) as Contract;
                await dsTokenFromAssetProviderWallet.approve(assetProvider, 1e6);

                await mockRegistryService.addWallet(owner);
                await onRamp.toggleInvestorSubscription(true);
                const [dsTokenAmount] = await onRamp.calculateDsTokenAmount(1e6);
                await expect(onRamp.swap(1e6, dsTokenAmount)).revertedWithCustomError(
                    dsTokenMock,
                    'ERC20InsufficientBalance',
                );
            });

            it('Should swap successfully - allowance asset provider - one step transfer', async function () {
                const {
                    onRamp,
                    mockRegistryService,
                    owner,
                    usdcMock,
                    dsTokenMock,
                    assetProviderWallet,
                    assetProvider,
                    custodianWallet,
                    feeCollector,
                } = await loadFixture(deployOnRampAllowance);
                await usdcMock.mint(owner, 1e6);
                await usdcMock.approve(onRamp, 1e6);

                const dsTokenFromAssetProviderWallet = dsTokenMock.connect(assetProviderWallet) as Contract;
                await dsTokenFromAssetProviderWallet.approve(assetProvider, 1e6);
                await dsTokenMock.issueTokens(assetProviderWallet, 1e6);

                await mockRegistryService.addWallet(owner);
                await onRamp.toggleInvestorSubscription(true);
                const [dsTokenAmount, rate, fee] = await onRamp.calculateDsTokenAmount(1e6);
                await expect(onRamp.swap(1e6, dsTokenAmount))
                    .emit(onRamp, 'Swap')
                    .withArgs(owner, dsTokenAmount, 1e6, owner, rate, fee, usdcMock);
                expect(await usdcMock.balanceOf(owner)).to.equal(0);
                expect(await dsTokenMock.balanceOf(owner)).to.equal(dsTokenAmount);
                // custodian wallet
                expect(await usdcMock.balanceOf(custodianWallet)).to.equal(980000);
                // fee collector
                expect(await usdcMock.balanceOf(feeCollector)).to.equal(1e6 - Number(dsTokenAmount));
                // asset provider wallet
                expect(await dsTokenMock.balanceOf(assetProviderWallet)).to.equal(1e6 - Number(dsTokenAmount));
            });

            it('Should swap successfully - allowance asset provider - one step transfer - Liquidity 8 decimals', async function () {
                const {
                    onRamp,
                    mockRegistryService,
                    owner,
                    usdcMock,
                    dsTokenMock,
                    assetProviderWallet,
                    assetProvider,
                    custodianWallet,
                    feeCollector,
                } = await loadFixture(deployOnRampAllowanceLiquidity8Decimals);
                await usdcMock.mint(owner, 1e8);
                await usdcMock.approve(onRamp, 1e8);

                const dsTokenFromAssetProviderWallet = dsTokenMock.connect(assetProviderWallet) as Contract;
                await dsTokenFromAssetProviderWallet.approve(assetProvider, 1e6);
                await dsTokenMock.issueTokens(assetProviderWallet, 1e6);

                await mockRegistryService.addWallet(owner);
                await onRamp.toggleInvestorSubscription(true);
                const [dsTokenAmount, rate, fee] = await onRamp.calculateDsTokenAmount(1e8);
                await expect(onRamp.swap(1e8, dsTokenAmount))
                  .emit(onRamp, 'Swap')
                  .withArgs(owner, dsTokenAmount, 1e8, owner, rate, fee, usdcMock);
                expect(await usdcMock.balanceOf(owner)).to.equal(0);
                expect(await dsTokenMock.balanceOf(owner)).to.equal(dsTokenAmount);
                // custodian wallet
                expect(await usdcMock.balanceOf(custodianWallet)).to.equal(98000000);
                // fee collector
                expect(await usdcMock.balanceOf(feeCollector)).to.equal(Number(fee));
                // asset provider wallet
                expect(await dsTokenMock.balanceOf(assetProviderWallet)).to.equal(1e6 - Number(dsTokenAmount));
            });

            it('Should swap successfully - allowance asset provider - one step transfer - Liquidity 3 decimals', async function () {
                const {
                    onRamp,
                    mockRegistryService,
                    owner,
                    usdcMock,
                    dsTokenMock,
                    assetProviderWallet,
                    assetProvider,
                    custodianWallet,
                    feeCollector,
                } = await loadFixture(deployOnRampAllowanceLiquidity3Decimals);
                await usdcMock.mint(owner, 1e3);
                await usdcMock.approve(onRamp, 1e3);

                const dsTokenFromAssetProviderWallet = dsTokenMock.connect(assetProviderWallet) as Contract;
                await dsTokenFromAssetProviderWallet.approve(assetProvider, 1e6);
                await dsTokenMock.issueTokens(assetProviderWallet, 1e6);

                await mockRegistryService.addWallet(owner);
                await onRamp.toggleInvestorSubscription(true);
                const [dsTokenAmount, rate, fee] = await onRamp.calculateDsTokenAmount(1e3);
                await expect(onRamp.swap(1e3, dsTokenAmount))
                  .emit(onRamp, 'Swap')
                  .withArgs(owner, dsTokenAmount, 1e3, owner, rate, fee, usdcMock);
                expect(await usdcMock.balanceOf(owner)).to.equal(0);
                expect(await dsTokenMock.balanceOf(owner)).to.equal(dsTokenAmount);
                // custodian wallet
                expect(await usdcMock.balanceOf(custodianWallet)).to.equal(980);
                // fee collector
                expect(await usdcMock.balanceOf(feeCollector)).to.equal(Number(fee));
                // asset provider wallet
                expect(await dsTokenMock.balanceOf(assetProviderWallet)).to.equal(1e6 - Number(dsTokenAmount));
            });

            it('Should swap successfully - allowance asset provider - two step transfer', async function () {
                const {
                    onRamp,
                    mockRegistryService,
                    owner,
                    usdcMock,
                    dsTokenMock,
                    assetProviderWallet,
                    assetProvider,
                    custodianWallet,
                    feeCollector,
                } = await loadFixture(deployOnRampAllowance);
                await usdcMock.mint(owner, 1e6);
                await usdcMock.approve(onRamp, 1e6);

                const dsTokenFromAssetProviderWallet = dsTokenMock.connect(assetProviderWallet) as Contract;
                await dsTokenFromAssetProviderWallet.approve(assetProvider, 1e6);
                await dsTokenMock.issueTokens(assetProviderWallet, 1e6);

                await mockRegistryService.addWallet(owner);
                await onRamp.toggleInvestorSubscription(true);
                await onRamp.toggleTwoStepTransfer(true);
                const [dsTokenAmount, rate, fee] = await onRamp.calculateDsTokenAmount(1e6);
                await expect(onRamp.swap(1e6, dsTokenAmount))
                    .emit(onRamp, 'Swap')
                    .withArgs(owner, dsTokenAmount, 1e6, owner, rate, fee, usdcMock);
                expect(await usdcMock.balanceOf(owner)).to.equal(0);
                expect(await dsTokenMock.balanceOf(owner)).to.equal(dsTokenAmount);
                // custodian wallet
                expect(await usdcMock.balanceOf(custodianWallet)).to.equal(980000);
                // fee collector
                expect(await usdcMock.balanceOf(feeCollector)).to.equal(1e6 - Number(dsTokenAmount));
                // asset provider wallet
                expect(await dsTokenMock.balanceOf(assetProviderWallet)).to.equal(1e6 - Number(dsTokenAmount));
            });

            it('Should swap successfully - minting asset provider - one step tranfer', async function () {
                const { onRamp, mockRegistryService, owner, usdcMock, dsTokenMock, custodianWallet, feeCollector } =
                    await loadFixture(deployOnRampMinting);
                await usdcMock.mint(owner, 1e6);
                await usdcMock.approve(onRamp, 1e6);

                await mockRegistryService.addWallet(owner);
                await onRamp.toggleInvestorSubscription(true);
                const [dsTokenAmount, rate, fee] = await onRamp.calculateDsTokenAmount(1e6);
                await expect(onRamp.swap(1e6, dsTokenAmount))
                    .emit(onRamp, 'Swap')
                    .withArgs(owner, dsTokenAmount, 1e6, owner, rate, fee, usdcMock);
                expect(await usdcMock.balanceOf(owner)).to.equal(0);
                expect(await dsTokenMock.balanceOf(owner)).to.equal(dsTokenAmount);
                // custodian wallet
                expect(await usdcMock.balanceOf(custodianWallet)).to.equal(980000);
                // fee collector
                expect(await usdcMock.balanceOf(feeCollector)).to.equal(1e6 - Number(dsTokenAmount));
            });

            it('Should swap successfully - minting asset provider - two step tranfer', async function () {
                const { onRamp, mockRegistryService, owner, usdcMock, dsTokenMock, custodianWallet, feeCollector } =
                    await loadFixture(deployOnRampMinting);
                await usdcMock.mint(owner, 1e6);
                await usdcMock.approve(onRamp, 1e6);

                await mockRegistryService.addWallet(owner);
                await onRamp.toggleInvestorSubscription(true);
                await onRamp.toggleTwoStepTransfer(true);
                const [dsTokenAmount, rate, fee] = await onRamp.calculateDsTokenAmount(1e6);
                await expect(onRamp.swap(1e6, dsTokenAmount))
                    .emit(onRamp, 'Swap')
                    .withArgs(owner, dsTokenAmount, 1e6, owner, rate, fee, usdcMock);
                expect(await usdcMock.balanceOf(owner)).to.equal(0);
                expect(await dsTokenMock.balanceOf(owner)).to.equal(dsTokenAmount);
                // custodian wallet
                expect(await usdcMock.balanceOf(custodianWallet)).to.equal(980000);
                // fee collector
                expect(await usdcMock.balanceOf(feeCollector)).to.equal(1e6 - Number(dsTokenAmount));
            });

            it('Should swap successfully - bridge usdc', async function () {
                const {
                    onRamp,
                    mockRegistryService,
                    owner,
                    usdcMock,
                    dsTokenMock,
                    custodianWallet,
                    feeCollector,
                    bridgeMock,
                } = await loadFixture(deployOnRampMinting);
                await usdcMock.mint(owner, 1e6);
                await usdcMock.approve(onRamp, 1e6);

                await mockRegistryService.addWallet(owner);
                await onRamp.toggleInvestorSubscription(true);
                await onRamp.updateBridgeParams(1, await bridgeMock.getAddress());
                const [dsTokenAmount, rate, fee] = await onRamp.calculateDsTokenAmount(1e6);
                await expect(onRamp.swap(1e6, dsTokenAmount))
                    .emit(onRamp, 'Swap')
                    .withArgs(owner, dsTokenAmount, 1e6, owner, rate, fee, usdcMock);
                expect(await usdcMock.balanceOf(owner)).to.equal(0); // burnt by bridge
                expect(await dsTokenMock.balanceOf(owner)).to.equal(dsTokenAmount);
                // custodian wallet
                expect(await usdcMock.balanceOf(custodianWallet)).to.equal(0); // burnt by bridge
                // fee collector
                expect(await usdcMock.balanceOf(feeCollector)).to.equal(1e6 - Number(dsTokenAmount));
            });
        });
    });
});
