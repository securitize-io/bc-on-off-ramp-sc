import { expect } from 'chai';
import { loadFixture } from '@nomicfoundation/hardhat-network-helpers';
import hre from 'hardhat';
import {
    deployOnRampExternalAssetProvider,
    deployOnRampExternalAssetProviderWithAdmin,
    deployOnRampExternalAssetProvider6x18,
    deployOnRampExternalAssetProvider18x6,
    deployOnRampExternalAssetProviderWithPsmAdapter,
    prepareSwap,
    prepareSwapViaAdapter,
    setGbPreviewFactor,
    calcFee,
    FEE_CASES,
    TOLERANCE_DENOMINATOR,
    DEFAULT_RATE_TOLERANCE,
    FEE_COLLECTOR,
    SEEDED_CAPACITY,
} from './external-asset-provider.fixture';

const MIN_OUT = 0n;

describe('On-Ramp External Asset Provider (swapExactIn via Grove Basin quote)', function () {
    // Cyfrin issue 019. The runbook documented three things the code does not do: a --redeem-tolerance
    // flag that crashes the task, a --single-step mode the PSM adapter cannot serve, and a funding
    // step whose only observable failure is a silent zero capacity. These tests exercise the
    // documented command with its documented flags, so runbook drift surfaces here instead of during
    // a deployment.
    describe('Documented deploy command', function () {
        const deployWith = async (overrides: Record<string, unknown>) => {
            const [deployer] = await hre.ethers.getSigners();
            const reg = await hre.ethers.deployContract('MockRegistryService', []);
            await reg.updateInvestor('id', '0x', 'AR', [deployer.address], [], [], []);
            const trust = await hre.ethers.deployContract('MockTrustService', []);
            const ds = await hre.ethers.deployContract('MockDSToken', [
                'DSToken',
                'DSToken',
                6,
                await reg.getAddress(),
                await trust.getAddress(),
            ]);
            const usdc = await hre.ethers.deployContract('MockERC20', ['USDC', 'USDC', 6]);
            const nav = await hre.ethers.deployContract('MockSecuritizeInternalNavProvider', [10n ** 6n]);
            const fee = await hre.ethers.deployContract('MockConfigurableFeeManager', [0n, deployer.address]);
            const adapter = await hre.ethers.deployContract('MockPSMAdapter', [await usdc.getAddress()]);
            await adapter.setCreditToken(await ds.getAddress());
            await adapter.setAvailableAsset(SEEDED_CAPACITY);

            return {
                adapter,
                run: async () =>
                    hre.run('deploy-on-ramp-external-asset-provider', {
                        asset: await ds.getAddress(),
                        liquidityToken: await usdc.getAddress(),
                        navProvider: await nav.getAddress(),
                        feeManager: await fee.getAddress(),
                        groveBasin: await adapter.getAddress(),
                        silenceLogs: true,
                        ...overrides,
                    }),
            };
        };

        it('applies --rate-tolerance to the deployed provider', async function () {
            const { run } = await deployWith({ rateTolerance: '2000' });
            const { assetProvider } = await run();
            expect(await assetProvider.rateTolerance()).to.equal(2000n);
        });

        it('applies --referral-code to the deployed provider', async function () {
            const { run } = await deployWith({ referralCode: '7' });
            const { assetProvider } = await run();
            expect(await assetProvider.referralCode()).to.equal(7n);
        });

        it('rejects --single-step before deploying anything', async function () {
            const { run } = await deployWith({ singleStep: true });
            await expect(run()).to.be.rejectedWith(/two-step only/);
        });

        it('refuses to finish when the wired provider reports zero deliverable capacity', async function () {
            const { adapter, run } = await deployWith({});
            await adapter.setAvailableAsset(0n);
            await expect(run()).to.be.rejectedWith(/availableAsset\(\) = 0/);
        });

        it('refuses to finish when capacity is below an explicit --min-available-asset', async function () {
            const { adapter, run } = await deployWith({ minAvailableAsset: '1000' });
            await adapter.setAvailableAsset(999n);
            await expect(run()).to.be.rejectedWith(/below the required 1000/);
        });

        it('accepts capacity exactly at --min-available-asset', async function () {
            const { adapter, run } = await deployWith({ minAvailableAsset: '1000' });
            await adapter.setAvailableAsset(1000n);
            const { assetProvider } = await run();
            expect(await assetProvider.availableAsset()).to.equal(1000n);
        });
    });

    // Single-step passes the investor — an arbitrary address — as the swap receiver, which the PSM
    // adapter rejects (IPSMAdapter.ReceiverNotApproved). The on-ramp refuses that configuration at
    // every entry point rather than leaving it as a valid-looking way to brick the ramp.
    describe('Single-step delivery is rejected', function () {
        it('enables two-step at initialization instead of inheriting the single-step default', async function () {
            const { onRamp } = await loadFixture(deployOnRampExternalAssetProvider);
            expect(await onRamp.twoStepTransfer()).to.equal(true);
        });

        it('reverts SingleStepNotSupported when an admin toggles two-step off', async function () {
            const { onRamp } = await loadFixture(deployOnRampExternalAssetProvider);
            await expect(onRamp.toggleTwoStepTransfer(false)).revertedWithCustomError(
                onRamp,
                'SingleStepNotSupported',
            );
            expect(await onRamp.twoStepTransfer()).to.equal(true);
        });

        it('rejects a non-admin caller too, unconditionally and before any role check', async function () {
            // Same shape as updateBridgeParams: the mode is refused for everyone, so the revert names
            // the unsupported configuration rather than the caller's missing role.
            const { onRamp, stranger } = await loadFixture(deployOnRampExternalAssetProvider);
            await expect(onRamp.connect(stranger).toggleTwoStepTransfer(false)).revertedWithCustomError(
                onRamp,
                'SingleStepNotSupported',
            );
        });

        it('reverts SameValueError when two-step is re-enabled while already on', async function () {
            const { onRamp } = await loadFixture(deployOnRampExternalAssetProvider);
            await expect(onRamp.toggleTwoStepTransfer(true)).revertedWithCustomError(onRamp, 'SameValueError');
        });

        it('answers twoStepTransfer through ITwoStepRamp without implementing it', async function () {
            // BaseExternalProvider.onlyTwoStepTransfer casts the ramp to the single-getter ITwoStepRamp
            // rather than to the concrete BaseOnOffRamp. No ramp inherits that interface — the cast
            // relies on the automatic accessor of the inherited `twoStepTransfer` public variable — so
            // this asserts the getter really is reachable that way, since nothing in the type system
            // links the two.
            const { onRamp } = await loadFixture(deployOnRampExternalAssetProvider);
            const asInterface = await hre.ethers.getContractAt('ITwoStepRamp', await onRamp.getAddress());
            expect(await asInterface.twoStepTransfer()).to.equal(true);
        });

        it('leaves IOnOffRamp free of the twoStepTransfer getter', async function () {
            // The getter is intentionally kept off the shared ramp interface: adding it there would
            // change the published ABI of every ramp, including those unrelated to the external
            // providers. Guards against a future refactor quietly widening IOnOffRamp.
            const iface = (await hre.artifacts.readArtifact('IOnOffRamp')).abi;
            expect(iface.some((e: { name?: string }) => e.name === 'twoStepTransfer')).to.equal(false);
        });
    });

    // The provider carries its own two-step gate (BaseExternalProvider.onlyTwoStepTransfer) as a
    // backstop. The production ExternalAssetProviderOnRamp can never reach it — it enables two-step at
    // initialization, rejects toggleTwoStepTransfer(false) and re-checks the flag in
    // _executeAssetTransfer before calling in — so reaching it takes a differently-wired on-ramp, the
    // scenario the backstop exists for. MockExternalAssetProviderOnRamp stands in for that.
    describe('Provider-side two-step backstop', function () {
        const wireMockOnRamp = async (twoStep: boolean) => {
            const ctx = await loadFixture(deployOnRampExternalAssetProvider);
            const mockOnRamp = await hre.ethers.deployContract('MockExternalAssetProviderOnRamp', [twoStep]);
            await ctx.assetProvider.setSecuritizeOnRamp(await mockOnRamp.getAddress());
            return { ...ctx, mockOnRamp, providerAddress: await ctx.assetProvider.getAddress() };
        };

        it('reverts TwoStepTransferRequired when the wired on-ramp reports single-step', async function () {
            const { assetProvider, mockOnRamp, providerAddress, investor } = await wireMockOnRamp(false);
            await expect(
                mockOnRamp.supplyExactIn(providerAddress, investor.address, 1_000n, 1_000n),
            ).revertedWithCustomError(assetProvider, 'TwoStepTransferRequired');
        });

        it('runs the gate ahead of the body, so the revert names the mode and not a symptom', async function () {
            // A zero net liquidity would hit ZeroAmountToSwap inside the body. Getting
            // TwoStepTransferRequired instead proves the modifier short-circuits first, which is what
            // keeps the misconfiguration diagnosable rather than surfacing as an unrelated failure.
            const { assetProvider, mockOnRamp, providerAddress, investor } = await wireMockOnRamp(false);
            await expect(
                mockOnRamp.supplyExactIn(providerAddress, investor.address, 0n, 0n),
            ).revertedWithCustomError(assetProvider, 'TwoStepTransferRequired');
        });

        it('lets the call through into the body when the wired on-ramp reports two-step', async function () {
            // Reaching ZeroAmountToSwap proves the gate is not a blanket block on supplyExactIn.
            const { assetProvider, mockOnRamp, providerAddress, investor } = await wireMockOnRamp(true);
            await expect(
                mockOnRamp.supplyExactIn(providerAddress, investor.address, 0n, 0n),
            ).revertedWithCustomError(assetProvider, 'ZeroAmountToSwap');
        });

        it('keeps onlySecuritizeOnRamp ahead of the mode gate', async function () {
            // A stranger must be told it is not the on-ramp, not that the mode is wrong — the mode of a
            // caller that has no standing is not the reason its call is refused.
            const { assetProvider, stranger, investor } = await wireMockOnRamp(false);
            await expect(
                assetProvider.connect(stranger).supplyExactIn(investor.address, 1_000n, 1_000n),
            ).revertedWithCustomError(assetProvider, 'UnauthorizedAccount');
        });

        it('reads the mode off the currently wired ramp after a rotation', async function () {
            // This is what the _ramp() hook buys over passing the ramp as a modifier argument: the gate
            // resolves the ramp from the same storage onlySecuritizeOnRamp authorizes against, so the
            // two can never drift apart.
            const { assetProvider, mockOnRamp, providerAddress, investor } = await wireMockOnRamp(true);
            const rotated = await hre.ethers.deployContract('MockExternalAssetProviderOnRamp', [false]);
            await assetProvider.setSecuritizeOnRamp(await rotated.getAddress());

            await expect(
                mockOnRamp.supplyExactIn(providerAddress, investor.address, 0n, 0n),
            ).revertedWithCustomError(assetProvider, 'UnauthorizedAccount');
            await expect(
                rotated.supplyExactIn(providerAddress, investor.address, 0n, 0n),
            ).revertedWithCustomError(assetProvider, 'TwoStepTransferRequired');
        });

        it('reflects a mode flip on the wired ramp without re-wiring the provider', async function () {
            const { assetProvider, mockOnRamp, providerAddress, investor } = await wireMockOnRamp(true);
            await expect(
                mockOnRamp.supplyExactIn(providerAddress, investor.address, 0n, 0n),
            ).revertedWithCustomError(assetProvider, 'ZeroAmountToSwap');

            await mockOnRamp.setTwoStepTransfer(false);
            await expect(
                mockOnRamp.supplyExactIn(providerAddress, investor.address, 0n, 0n),
            ).revertedWithCustomError(assetProvider, 'TwoStepTransferRequired');
        });

        it('keeps the TwoStepTransferRequired selector stable across the interface move', async function () {
            // The error moved from IExternalLiquidityProvider up to the shared IExternalProvider so the
            // on-ramp provider could raise it too. Same name and signature, so the selector must not
            // move: off-ramp integrators decode this revert by selector.
            expect(hre.ethers.id('TwoStepTransferRequired()').slice(0, 10)).to.equal('0x55ab5ab8');
        });
    });

    describe('Deploy task — admin handover', function () {
        it('keeps the deployer as DEFAULT_ADMIN_ROLE when no admin is provided', async function () {
            const { onRamp, assetProvider } = await loadFixture(deployOnRampExternalAssetProvider);
            const [deployer] = await hre.ethers.getSigners();
            const role = await onRamp.DEFAULT_ADMIN_ROLE();

            expect(await onRamp.hasRole(role, deployer.address)).to.equal(true);
            expect(await assetProvider.hasRole(role, deployer.address)).to.equal(true);
        });

        it('grants DEFAULT_ADMIN_ROLE to the new admin on both contracts', async function () {
            const { onRamp, assetProvider, admin } = await loadFixture(deployOnRampExternalAssetProviderWithAdmin);
            const role = await onRamp.DEFAULT_ADMIN_ROLE();

            expect(await onRamp.hasRole(role, admin.address)).to.equal(true);
            expect(await assetProvider.hasRole(role, admin.address)).to.equal(true);
        });

        it('renounces the deployer DEFAULT_ADMIN_ROLE on both contracts', async function () {
            const { onRamp, assetProvider, deployer } = await loadFixture(deployOnRampExternalAssetProviderWithAdmin);
            const role = await onRamp.DEFAULT_ADMIN_ROLE();

            expect(await onRamp.hasRole(role, deployer.address)).to.equal(false);
            expect(await assetProvider.hasRole(role, deployer.address)).to.equal(false);
        });

        it('lets the new admin exercise an admin-only function while the deployer cannot', async function () {
            const { onRamp, admin, deployer } = await loadFixture(deployOnRampExternalAssetProviderWithAdmin);

            // pause() is gated by DEFAULT_ADMIN_ROLE (BaseContract): admin succeeds, deployer reverts.
            await expect(onRamp.connect(admin).pause()).to.not.be.reverted;
            await expect(onRamp.connect(deployer).unpause()).to.be.reverted;
            await expect(onRamp.connect(admin).unpause()).to.not.be.reverted;
        });
    });

    // BC-2323 upgrade path: the change adds no state variables, so the task is a pure implementation
    // swap. Every precondition — code at the proxy, storage layout, and the wired external provider
    // answering IPSMAdapter.availableAsset() — is checked BEFORE any transaction is sent, because
    // none of them can be undone afterwards. The post-upgrade reads are migration evidence and an
    // operational readiness report (pause flag), not preconditions.
    describe('Upgrade task — upgrade-external-asset-provider', function () {
        it('upgrades the proxy and confirms availableAsset() resolves through the adapter', async function () {
            const ctx = await loadFixture(deployOnRampExternalAssetProviderWithPsmAdapter);
            const { assetProvider, psmAdapterMock } = ctx;
            await psmAdapterMock.setAvailableAsset(777_000n);
            const proxyAddress = await assetProvider.getAddress();

            const result = await hre.run('upgrade-external-asset-provider', {
                proxyAddress,
                silenceLogs: true,
            });

            expect(result.proxyAddress).to.equal(proxyAddress);
            expect(result.externalProvider).to.equal(await psmAdapterMock.getAddress());
            expect(result.availableAsset).to.equal(777_000n);
            expect(result.adapterAvailableAsset).to.equal(777_000n);
            // Non-zero capacity: the proxy read matching the adapter read is conclusive evidence that
            // the proxy delegates, so the migration is reported as confirmed.
            expect(result.migrationConfirmed).to.equal(true);
            expect(result.paused).to.equal(false);
            // Configuration survives the implementation swap.
            expect(await assetProvider.availableAsset()).to.equal(777_000n);
        });

        it('reports the migration as unconfirmed when the adapter reports zero capacity', async function () {
            const ctx = await loadFixture(deployOnRampExternalAssetProviderWithPsmAdapter);
            const { assetProvider, psmAdapterMock } = ctx;
            // Both the old (balance at an adapter that holds no inventory) and the new (delegated)
            // implementation return zero here, so this read cannot tell a migrated proxy from an
            // unmigrated one. The task must not claim success on it.
            await psmAdapterMock.setAvailableAsset(0n);

            const result = await hre.run('upgrade-external-asset-provider', {
                proxyAddress: await assetProvider.getAddress(),
                silenceLogs: true,
            });

            expect(result.availableAsset).to.equal(0n);
            expect(result.adapterAvailableAsset).to.equal(0n);
            expect(result.migrationConfirmed).to.equal(false);
        });

        it('reports a paused provider instead of certifying it as ready', async function () {
            const ctx = await loadFixture(deployOnRampExternalAssetProviderWithPsmAdapter);
            const { assetProvider, psmAdapterMock } = ctx;
            await psmAdapterMock.setAvailableAsset(500_000n);
            // supplyExactIn is `whenNotPaused` while availableAsset() is not, and _authorizeUpgrade
            // carries no pause gate: the upgrade applies cleanly while every subscription still
            // reverts. The healthy capacity reading must not be read as readiness.
            await assetProvider.pause();

            const result = await hre.run('upgrade-external-asset-provider', {
                proxyAddress: await assetProvider.getAddress(),
                silenceLogs: true,
            });

            expect(result.paused).to.equal(true);
            expect(result.migrationConfirmed).to.equal(true);
            expect(result.availableAsset).to.equal(500_000n);
            // The task reports the pause; it must never clear it as a side effect of an upgrade.
            expect(await assetProvider.paused()).to.equal(true);
        });

        it('keeps the wiring and stays operational after the upgrade', async function () {
            const ctx = await loadFixture(deployOnRampExternalAssetProviderWithPsmAdapter);
            const { onRamp, assetProvider, usdcMock, dsTokenMock, navProviderMock, investor } = ctx;
            const gross = 1_000_000_000n;
            const { expected } = await prepareSwapViaAdapter(ctx, gross, 0n);

            await hre.run('upgrade-external-asset-provider', {
                proxyAddress: await assetProvider.getAddress(),
                silenceLogs: true,
            });

            expect(await assetProvider.liquidityToken()).to.equal(await usdcMock.getAddress());
            expect(await assetProvider.asset()).to.equal(await dsTokenMock.getAddress());
            expect(await assetProvider.navProvider()).to.equal(await navProviderMock.getAddress());
            expect(await assetProvider.securitizeOnRamp()).to.equal(await onRamp.getAddress());
            expect(await assetProvider.rateTolerance()).to.equal(DEFAULT_RATE_TOLERANCE);

            await onRamp.connect(investor).swap(gross, MIN_OUT);
            expect(await dsTokenMock.balanceOf(investor.address)).to.equal(expected);
        });

        it('reverts when the proxy address holds no contract', async function () {
            await loadFixture(deployOnRampExternalAssetProviderWithPsmAdapter);
            const [, , stranger] = await hre.ethers.getSigners();
            await expect(
                hre.run('upgrade-external-asset-provider', { proxyAddress: stranger.address, silenceLogs: true }),
            ).to.be.rejectedWith('No contract deployed at');
        });

        it('reverts on a malformed proxy address', async function () {
            await expect(
                hre.run('upgrade-external-asset-provider', { proxyAddress: '0xnot-an-address', silenceLogs: true }),
            ).to.be.rejected;
        });

        it('aborts before sending any transaction when the wired provider cannot answer availableAsset()', async function () {
            const ctx = await loadFixture(deployOnRampExternalAssetProviderWithPsmAdapter);
            const { assetProvider, psmAdapterMock } = ctx;
            const proxyAddress = await assetProvider.getAddress();
            const implementationBefore = await hre.upgrades.erc1967.getImplementationAddress(proxyAddress);
            // An external provider whose capacity view is unavailable leaves the upgraded provider
            // unable to serve subscriptions. The check has to run before upgradeProxy: its failure
            // branch cannot undo an upgrade that already applied.
            await psmAdapterMock.setAvailableAssetReverts(true);

            await expect(
                hre.run('upgrade-external-asset-provider', { proxyAddress, silenceLogs: true }),
            ).to.be.rejectedWith('Aborting before the upgrade');

            // The decisive assertion: nothing was sent, so the proxy still runs the old code.
            expect(await hre.upgrades.erc1967.getImplementationAddress(proxyAddress)).to.equal(implementationBefore);
        });

        it('surfaces the underlying revert instead of asserting a single cause under --silence-logs', async function () {
            const ctx = await loadFixture(deployOnRampExternalAssetProviderWithPsmAdapter);
            const { assetProvider, psmAdapterMock } = ctx;
            await psmAdapterMock.setAvailableAssetReverts(true);

            const error = await hre
                .run('upgrade-external-asset-provider', {
                    proxyAddress: await assetProvider.getAddress(),
                    silenceLogs: true,
                })
                .then(
                    () => undefined,
                    (e: Error) => e,
                );

            expect(error, 'the task should have rejected').to.not.equal(undefined);
            // The observed revert reaches the operator instead of a confident diagnosis of one cause,
            // and it does so on the thrown message, which is the only channel left under
            // --silence-logs. The original error is chained for programmatic callers.
            expect((error as Error).message).to.contain('Underlying error:');
            expect((error as Error).message).to.contain('AvailableAssetUnavailable');
            expect((error as Error).cause).to.not.equal(undefined);
        });
    });

    describe('Creation & initialization', function () {
        it('stores the configured wiring', async function () {
            const { onRamp, assetProvider, usdcMock, dsTokenMock, groveBasinMock, navProviderMock } = await loadFixture(
                deployOnRampExternalAssetProvider,
            );
            expect(await assetProvider.liquidityToken()).to.equal(await usdcMock.getAddress());
            expect(await assetProvider.asset()).to.equal(await dsTokenMock.getAddress());
            expect(await assetProvider.securitizeOnRamp()).to.equal(await onRamp.getAddress());
            expect(await assetProvider.navProvider()).to.equal(await navProviderMock.getAddress());
            expect(await assetProvider.externalProvider()).to.equal(await groveBasinMock.getAddress());
            expect(await assetProvider.rateTolerance()).to.equal(DEFAULT_RATE_TOLERANCE);
            expect(await assetProvider.TOLERANCE_DENOMINATOR()).to.equal(TOLERANCE_DENOMINATOR);
            // custodianWallet must point at the provider so net USDC settles there before the swap.
            expect(await onRamp.custodianWallet()).to.equal(await assetProvider.getAddress());
            expect(await onRamp.assetProvider()).to.equal(await assetProvider.getAddress());
            // provider and on-ramp must price with the same NAV provider for the binding to hold.
            expect(await assetProvider.navProvider()).to.equal(await onRamp.navProvider());
            // two-step is the default for RWA compliance (asset delivered from the on-ramp).
            expect(await onRamp.twoStepTransfer()).to.equal(true);
        });

        it('cannot be initialized twice', async function () {
            const { assetProvider, usdcMock, dsTokenMock, navProviderMock, groveBasinMock } = await loadFixture(
                deployOnRampExternalAssetProvider,
            );
            await expect(
                assetProvider.initialize(
                    await usdcMock.getAddress(),
                    await dsTokenMock.getAddress(),
                    await navProviderMock.getAddress(),
                    await groveBasinMock.getAddress(),
                ),
            ).revertedWithCustomError(assetProvider, 'InvalidInitialization');
        });

        it('reports version and implementation', async function () {
            const { assetProvider } = await loadFixture(deployOnRampExternalAssetProvider);
            expect(await assetProvider.getInitializedVersion()).to.equal(1);
            // eslint-disable-next-line @typescript-eslint/no-unused-expressions
            expect(await assetProvider.getImplementationAddress()).to.exist;
        });

        it('reverts on zero address arguments', async function () {
            const { usdcMock, dsTokenMock, navProviderMock, groveBasinMock } = await loadFixture(
                deployOnRampExternalAssetProvider,
            );
            const Factory = await hre.ethers.getContractFactory('ExternalAssetProvider');
            const ok = [
                await usdcMock.getAddress(),
                await dsTokenMock.getAddress(),
                await navProviderMock.getAddress(),
                await groveBasinMock.getAddress(),
            ];
            for (let i = 0; i < 4; i++) {
                const args = [...ok];
                args[i] = hre.ethers.ZeroAddress;
                await expect(hre.upgrades.deployProxy(Factory, args, { kind: 'uups' })).revertedWithCustomError(
                    Factory,
                    'NonZeroAddressError',
                );
            }
        });

        // initialize() validates the Grove Basin wiring via _validateExternalProviderConfig
        // (initialize -> __BaseExternalProvider_init -> _setExternalProvider).
        describe('Grove Basin config validation at initialize', function () {
            const deployProxyWith = async (
                groveBasin: string,
                ctx: Awaited<ReturnType<typeof deployOnRampExternalAssetProvider>>,
            ) => {
                const Factory = await hre.ethers.getContractFactory('ExternalAssetProvider');
                const promise = hre.upgrades.deployProxy(
                    Factory,
                    [
                        await ctx.usdcMock.getAddress(),
                        await ctx.dsTokenMock.getAddress(),
                        await ctx.navProviderMock.getAddress(),
                        groveBasin,
                    ],
                    { kind: 'uups' },
                );
                return { Factory, promise };
            };

            it('reverts when the Grove Basin address is not a contract', async function () {
                const ctx = await loadFixture(deployOnRampExternalAssetProvider);
                const { Factory, promise } = await deployProxyWith(ctx.stranger.address, ctx);
                await expect(promise).revertedWithCustomError(Factory, 'NotAContract');
            });

            it('reverts when collateralToken does not match the liquidity token', async function () {
                const ctx = await loadFixture(deployOnRampExternalAssetProvider);
                // collateralToken = DSToken (not USDC)
                const wrongBasin = await hre.ethers.deployContract('MockGroveBasin', [
                    await ctx.dsTokenMock.getAddress(),
                ]);
                await wrongBasin.setCreditToken(await ctx.dsTokenMock.getAddress());
                const { Factory, promise } = await deployProxyWith(await wrongBasin.getAddress(), ctx);
                await expect(promise).revertedWithCustomError(Factory, 'CollateralTokenMismatch');
            });

            it('reverts when creditToken does not match the asset', async function () {
                const ctx = await loadFixture(deployOnRampExternalAssetProvider);
                // collateralToken = USDC (ok) but creditToken = USDC (not the asset)
                const wrongBasin = await hre.ethers.deployContract('MockGroveBasin', [await ctx.usdcMock.getAddress()]);
                await wrongBasin.setCreditToken(await ctx.usdcMock.getAddress());
                const { Factory, promise } = await deployProxyWith(await wrongBasin.getAddress(), ctx);
                await expect(promise).revertedWithCustomError(Factory, 'CreditTokenMismatch');
            });

            it('reverts when the Grove Basin pocket is the zero address', async function () {
                const ctx = await loadFixture(deployOnRampExternalAssetProvider);
                const zeroPocket = await hre.ethers.deployContract('MockGroveBasinZeroPocket', [
                    await ctx.usdcMock.getAddress(),
                    await ctx.dsTokenMock.getAddress(),
                ]);
                const { Factory, promise } = await deployProxyWith(await zeroPocket.getAddress(), ctx);
                await expect(promise).revertedWithCustomError(Factory, 'PocketZeroAddressError');
            });

            it('reverts when the Grove Basin swapToken overlaps the liquidity token', async function () {
                const ctx = await loadFixture(deployOnRampExternalAssetProvider);
                const overlapBasin = await hre.ethers.deployContract('MockGroveBasin', [
                    await ctx.usdcMock.getAddress(),
                ]);
                await overlapBasin.setCreditToken(await ctx.dsTokenMock.getAddress());
                // swapToken == collateralToken (USDC) → misroutes the custodian for the liquidity leg.
                await overlapBasin.setSwapToken(await ctx.usdcMock.getAddress());
                const { Factory, promise } = await deployProxyWith(await overlapBasin.getAddress(), ctx);
                await expect(promise)
                    .revertedWithCustomError(Factory, 'SwapTokenOverlap')
                    .withArgs(await ctx.usdcMock.getAddress());
            });

            it('reverts when the Grove Basin swapToken overlaps the asset', async function () {
                const ctx = await loadFixture(deployOnRampExternalAssetProvider);
                const overlapBasin = await hre.ethers.deployContract('MockGroveBasin', [
                    await ctx.usdcMock.getAddress(),
                ]);
                await overlapBasin.setCreditToken(await ctx.dsTokenMock.getAddress());
                // swapToken == creditToken (asset) → misroutes the custodian for the asset leg.
                await overlapBasin.setSwapToken(await ctx.dsTokenMock.getAddress());
                const { Factory, promise } = await deployProxyWith(await overlapBasin.getAddress(), ctx);
                await expect(promise)
                    .revertedWithCustomError(Factory, 'SwapTokenOverlap')
                    .withArgs(await ctx.dsTokenMock.getAddress());
            });
        });
    });

    describe('setSecuritizeOnRamp', function () {
        it('validates and emits, restricted to admin', async function () {
            const { assetProvider, onRamp, stranger } = await loadFixture(deployOnRampExternalAssetProvider);
            await expect(assetProvider.connect(stranger).setSecuritizeOnRamp(stranger.address)).revertedWithCustomError(
                assetProvider,
                'AccessControlUnauthorizedAccount',
            );

            await expect(assetProvider.setSecuritizeOnRamp(hre.ethers.ZeroAddress)).revertedWithCustomError(
                assetProvider,
                'NonZeroAddressError',
            );

            await expect(assetProvider.setSecuritizeOnRamp(stranger.address))
                .to.emit(assetProvider, 'SecuritizeOnRampUpdated')
                .withArgs(await onRamp.getAddress(), stranger.address);
            expect(await assetProvider.securitizeOnRamp()).to.equal(stranger.address);
        });
    });

    describe('updateNavProvider', function () {
        it('validates, emits and updates state, restricted to admin', async function () {
            const { assetProvider, stranger, navProviderMock, zeroRateNavProviderMock } = await loadFixture(
                deployOnRampExternalAssetProvider,
            );

            await expect(
                assetProvider.connect(stranger).updateNavProvider(await zeroRateNavProviderMock.getAddress()),
            ).revertedWithCustomError(assetProvider, 'AccessControlUnauthorizedAccount');

            await expect(assetProvider.updateNavProvider(hre.ethers.ZeroAddress)).revertedWithCustomError(
                assetProvider,
                'NonZeroAddressError',
            );

            await expect(assetProvider.updateNavProvider(await zeroRateNavProviderMock.getAddress()))
                .to.emit(assetProvider, 'NavProviderUpdated')
                .withArgs(await navProviderMock.getAddress(), await zeroRateNavProviderMock.getAddress());
            expect(await assetProvider.navProvider()).to.equal(await zeroRateNavProviderMock.getAddress());
        });

        it('rewires the NAV used in the rate-band cross-check and realigns a bricked provider', async function () {
            const ctx = await loadFixture(deployOnRampExternalAssetProvider);
            const { onRamp, assetProvider, investor, navProviderMock, zeroRateNavProviderMock } = ctx;
            const gross = 1_000_000_000n;
            const { expected } = await prepareSwap(ctx, gross, 0n);

            // Point the provider's NAV to a zero-rate source: the band cross-check now reverts,
            // bricking every subscription while the on-ramp's NAV stays healthy.
            await assetProvider.updateNavProvider(await zeroRateNavProviderMock.getAddress());
            await expect(onRamp.connect(investor).swap(gross, MIN_OUT)).revertedWithCustomError(
                assetProvider,
                'NonZeroNavRateError',
            );

            // Realign the provider back with the on-ramp's NAV: subscriptions recover with no upgrade.
            await assetProvider.updateNavProvider(await navProviderMock.getAddress());
            await expect(onRamp.connect(investor).swap(gross, MIN_OUT)).to.emit(onRamp, 'Swap');
            expect(await ctx.dsTokenMock.balanceOf(investor.address)).to.equal(expected);
        });
    });

    describe('Admin configuration', function () {
        it('setExternalProvider validations and event', async function () {
            const ctx = await loadFixture(deployOnRampExternalAssetProvider);
            const { assetProvider, usdcMock, dsTokenMock, groveBasinMock, stranger } = ctx;

            await expect(
                assetProvider.connect(stranger).setExternalProvider(await groveBasinMock.getAddress()),
            ).revertedWithCustomError(assetProvider, 'AccessControlUnauthorizedAccount');

            await expect(assetProvider.setExternalProvider(hre.ethers.ZeroAddress)).revertedWithCustomError(
                assetProvider,
                'NonZeroAddressError',
            );

            await expect(assetProvider.setExternalProvider(stranger.address)).revertedWithCustomError(
                assetProvider,
                'NotAContract',
            );

            const wrongCredit = await hre.ethers.deployContract('MockGroveBasin', [await usdcMock.getAddress()]);
            await wrongCredit.setCreditToken(await usdcMock.getAddress());
            await expect(assetProvider.setExternalProvider(await wrongCredit.getAddress())).revertedWithCustomError(
                assetProvider,
                'CreditTokenMismatch',
            );

            // Valid rotation target: an adapter, the only shape that answers availableAsset(). The
            // plain MockGroveBasin used above for the token-wiring cases is rejected by the
            // capability probe, which is covered in its own describe block below.
            const newBasin = await hre.ethers.deployContract('MockPSMAdapter', [await usdcMock.getAddress()]);
            await newBasin.setCreditToken(await dsTokenMock.getAddress());
            await expect(assetProvider.setExternalProvider(await newBasin.getAddress()))
                .to.emit(assetProvider, 'ExternalProviderUpdated')
                .withArgs(await groveBasinMock.getAddress(), await newBasin.getAddress());
            expect(await assetProvider.externalProvider()).to.equal(await newBasin.getAddress());
        });

        // BC-2323: availableAsset() delegates to IPSMAdapter.availableAsset() unguarded and
        // supplyExactIn gates every subscription on it, so a candidate that cannot answer it would
        // take the on-ramp down until an admin rotated the wiring back. The token-layout validation
        // does not cover this, so the provider probes the candidate before storing it.
        describe('External provider capability probe', function () {
            const deployNoCapacityBasin = async (
                ctx: Awaited<ReturnType<typeof deployOnRampExternalAssetProvider>>,
                permissiveFallback: boolean,
            ) =>
                hre.ethers.deployContract('MockGroveBasinNoCapacity', [
                    await ctx.usdcMock.getAddress(),
                    await ctx.dsTokenMock.getAddress(),
                    permissiveFallback,
                ]);

            it('rejects a rotation to a provider that does not implement availableAsset()', async function () {
                const ctx = await loadFixture(deployOnRampExternalAssetProvider);
                const { assetProvider, groveBasinMock } = ctx;
                const noCapacity = await deployNoCapacityBasin(ctx, false);

                await expect(assetProvider.setExternalProvider(await noCapacity.getAddress()))
                    .revertedWithCustomError(assetProvider, 'ExternalProviderMissingAvailableAsset')
                    .withArgs(await noCapacity.getAddress());
                // The rejected candidate must not have displaced the working wiring.
                expect(await assetProvider.externalProvider()).to.equal(await groveBasinMock.getAddress());
            });

            it('rejects a provider whose fallback answers availableAsset() with empty return data', async function () {
                const ctx = await loadFixture(deployOnRampExternalAssetProvider);
                const { assetProvider } = ctx;
                // A permissive fallback returns success with no data: a try/catch probe would pass it
                // and then revert on the ABI decode outside the catch. The return-data length check
                // rejects it here, while it is still recoverable.
                const permissive = await deployNoCapacityBasin(ctx, true);

                await expect(assetProvider.setExternalProvider(await permissive.getAddress()))
                    .revertedWithCustomError(assetProvider, 'ExternalProviderMissingAvailableAsset')
                    .withArgs(await permissive.getAddress());
            });

            it('rejects a provider whose availableAsset() reverts', async function () {
                const ctx = await loadFixture(deployOnRampExternalAssetProviderWithPsmAdapter);
                const { assetProvider, psmAdapterMock, usdcMock, dsTokenMock } = ctx;
                const candidate = await hre.ethers.deployContract('MockPSMAdapter', [await usdcMock.getAddress()]);
                await candidate.setCreditToken(await dsTokenMock.getAddress());
                await candidate.setAvailableAssetReverts(true);

                await expect(assetProvider.setExternalProvider(await candidate.getAddress()))
                    .revertedWithCustomError(assetProvider, 'ExternalProviderMissingAvailableAsset')
                    .withArgs(await candidate.getAddress());
                expect(await assetProvider.externalProvider()).to.equal(await psmAdapterMock.getAddress());
            });

            it('accepts a rotation to a provider that answers availableAsset()', async function () {
                const ctx = await loadFixture(deployOnRampExternalAssetProvider);
                const { assetProvider, usdcMock, dsTokenMock, groveBasinMock } = ctx;
                const adapter = await hre.ethers.deployContract('MockPSMAdapter', [await usdcMock.getAddress()]);
                await adapter.setCreditToken(await dsTokenMock.getAddress());
                await adapter.setAvailableAsset(123_456n);

                await expect(assetProvider.setExternalProvider(await adapter.getAddress()))
                    .to.emit(assetProvider, 'ExternalProviderUpdated')
                    .withArgs(await groveBasinMock.getAddress(), await adapter.getAddress());
                expect(await assetProvider.availableAsset()).to.equal(123_456n);
            });

            it('rejects the same provider on the initialization path', async function () {
                const ctx = await loadFixture(deployOnRampExternalAssetProvider);
                const { assetProvider, usdcMock, dsTokenMock, navProviderMock } = ctx;
                const noCapacity = await deployNoCapacityBasin(ctx, false);
                const Factory = await hre.ethers.getContractFactory('ExternalAssetProvider');

                await expect(
                    hre.upgrades.deployProxy(
                        Factory,
                        [
                            await usdcMock.getAddress(),
                            await dsTokenMock.getAddress(),
                            await navProviderMock.getAddress(),
                            await noCapacity.getAddress(),
                        ],
                        { kind: 'uups' },
                    ),
                ).revertedWithCustomError(assetProvider, 'ExternalProviderMissingAvailableAsset');
            });
        });

        it('setReferralCode and setRateTolerance validations and events', async function () {
            const { assetProvider, stranger } = await loadFixture(deployOnRampExternalAssetProvider);

            await expect(assetProvider.connect(stranger).setReferralCode(7)).revertedWithCustomError(
                assetProvider,
                'AccessControlUnauthorizedAccount',
            );
            await expect(assetProvider.setReferralCode(7)).to.emit(assetProvider, 'ReferralCodeUpdated').withArgs(0, 7);

            await expect(assetProvider.setRateTolerance(TOLERANCE_DENOMINATOR + 1n))
                .revertedWithCustomError(assetProvider, 'InvalidRateToleranceError')
                .withArgs(TOLERANCE_DENOMINATOR + 1n);
            await expect(assetProvider.setRateTolerance(2_000n))
                .to.emit(assetProvider, 'RateToleranceUpdated')
                .withArgs(DEFAULT_RATE_TOLERANCE, 2_000n);
        });

        it('only admin can pause/unpause', async function () {
            const { assetProvider, stranger } = await loadFixture(deployOnRampExternalAssetProvider);
            await expect(assetProvider.connect(stranger).pause()).revertedWithCustomError(
                assetProvider,
                'AccessControlUnauthorizedAccount',
            );
            await assetProvider.pause();
            await assetProvider.unpause();
        });
    });

    // availableAsset() delegates to IPSMAdapter.availableAsset() on the wired external provider: the
    // external provider is the authority on its own deliverable capacity, which the provider reports
    // verbatim and never derives from a balance of its own (see the BC-2323 block below).
    describe('availableAsset', function () {
        it('reports verbatim what the wired external provider answers', async function () {
            const ctx = await loadFixture(deployOnRampExternalAssetProvider);
            const { assetProvider, groveBasinMock } = ctx;
            expect(await assetProvider.availableAsset()).to.equal(SEEDED_CAPACITY);
            await groveBasinMock.setAvailableAsset(123_456n);
            expect(await assetProvider.availableAsset()).to.equal(123_456n);
            await groveBasinMock.setAvailableAsset(0n);
            expect(await assetProvider.availableAsset()).to.equal(0n);
        });

        it('is decoupled from the asset balance held at the external provider address', async function () {
            const ctx = await loadFixture(deployOnRampExternalAssetProvider);
            const { assetProvider, dsTokenMock, groveBasinMock } = ctx;
            // A donation to the provider address does not raise the reported capacity: the gate reads
            // the provider's own view, not its inventory.
            await dsTokenMock.mint(await groveBasinMock.getAddress(), 123_456n);
            expect(await assetProvider.availableAsset()).to.equal(SEEDED_CAPACITY);
        });
    });

    // ─────────────────────────────────────────────────────────────────────────
    // BC-2323 — availableAsset() must delegate to IPSMAdapter.availableAsset().
    //
    // The production external provider is a PSM adapter: it pushes the asset from the PSM's send
    // custodian and therefore holds no inventory of its own. Reading the raw asset balance at the
    // adapter address reported zero, so the liquidity gate in supplyExactIn rejected every
    // subscription with InsufficientAssetLiquidity. Delegating to the adapter's own capacity view —
    // which accounts for the PSM rate limits plus the send custodian's inventory and allowance —
    // restores the flow while keeping the gate meaningful.
    // ─────────────────────────────────────────────────────────────────────────
    describe('availableAsset via IPSMAdapter (PSM adapter as external provider)', function () {
        it('reports the adapter capacity while the adapter holds no asset inventory', async function () {
            const { assetProvider, psmAdapterMock, dsTokenMock } = await loadFixture(
                deployOnRampExternalAssetProviderWithPsmAdapter,
            );
            await psmAdapterMock.setAvailableAsset(500_000n);

            // The adapter's own balance is zero — the pre-fix balance read would have reported 0.
            expect(await dsTokenMock.balanceOf(await psmAdapterMock.getAddress())).to.equal(0n);
            expect(await assetProvider.availableAsset()).to.equal(500_000n);
        });

        it('tracks the capacity the adapter reports', async function () {
            const { assetProvider, psmAdapterMock } = await loadFixture(
                deployOnRampExternalAssetProviderWithPsmAdapter,
            );
            expect(await assetProvider.availableAsset()).to.equal(SEEDED_CAPACITY);
            await psmAdapterMock.setAvailableAsset(0n);
            expect(await assetProvider.availableAsset()).to.equal(0n);
            await psmAdapterMock.setAvailableAsset(hre.ethers.MaxUint256);
            expect(await assetProvider.availableAsset()).to.equal(hre.ethers.MaxUint256);
        });

        it('returns zero when the adapter reports a blocking condition (swap disabled, inactive collateral/benefactor)', async function () {
            const ctx = await loadFixture(deployOnRampExternalAssetProviderWithPsmAdapter);
            const { assetProvider, psmAdapterMock, dsTokenMock, assetCustodian } = ctx;
            // Custodian fully funded, yet the adapter reports zero deliverable capacity.
            await dsTokenMock.mint(assetCustodian.address, 1_000_000_000n);
            await psmAdapterMock.setAvailableAsset(0n);
            expect(await assetProvider.availableAsset()).to.equal(0n);
        });

        it('propagates a revert from the adapter capacity view', async function () {
            const ctx = await loadFixture(deployOnRampExternalAssetProviderWithPsmAdapter);
            const { onRamp, psmAdapterMock, investor } = ctx;
            const gross = 1_000_000_000n;
            await prepareSwapViaAdapter(ctx, gross, 0n);

            await psmAdapterMock.setAvailableAssetReverts(true);
            await expect(ctx.assetProvider.availableAsset()).revertedWithCustomError(
                psmAdapterMock,
                'AvailableAssetUnavailable',
            );
            // The gate is on the subscription path, so the subscription reverts with it.
            await expect(onRamp.connect(investor).swap(gross, MIN_OUT)).revertedWithCustomError(
                psmAdapterMock,
                'AvailableAssetUnavailable',
            );
        });

        it('completes the subscription with an adapter that holds no inventory (BC-2323 regression)', async function () {
            const ctx = await loadFixture(deployOnRampExternalAssetProviderWithPsmAdapter);
            const { onRamp, assetProvider, psmAdapterMock, assetCustodian, usdcMock, dsTokenMock, investor } = ctx;
            const gross = 1_000_000_000n;
            const { expected, net } = await prepareSwapViaAdapter(ctx, gross, 0n);

            await expect(onRamp.connect(investor).swap(gross, MIN_OUT)).to.emit(onRamp, 'Swap');

            // Asset delivered from the send custodian, routed adapter -> on-ramp -> investor.
            expect(await dsTokenMock.balanceOf(investor.address)).to.equal(expected);
            expect(await dsTokenMock.balanceOf(assetCustodian.address)).to.equal(0n);
            expect(await dsTokenMock.balanceOf(await psmAdapterMock.getAddress())).to.equal(0n);
            expect(await dsTokenMock.balanceOf(await onRamp.getAddress())).to.equal(0n);
            expect(await dsTokenMock.balanceOf(await assetProvider.getAddress())).to.equal(0n);
            // Net liquidity consumed by the adapter; the provider keeps no treasury.
            expect(await usdcMock.balanceOf(await psmAdapterMock.getAddress())).to.equal(net);
            expect(await usdcMock.balanceOf(await assetProvider.getAddress())).to.equal(0n);
        });

        it('accepts a quote exactly equal to the reported capacity (gate boundary)', async function () {
            const ctx = await loadFixture(deployOnRampExternalAssetProviderWithPsmAdapter);
            const { onRamp, assetProvider, dsTokenMock, investor } = ctx;
            const gross = 1_000_000_000n;
            // reportedAvailable == expected: the gate rejects on `>`, so the equality case must pass.
            const { expected } = await prepareSwapViaAdapter(ctx, gross, 0n);
            expect(await assetProvider.availableAsset()).to.equal(expected);

            await onRamp.connect(investor).swap(gross, MIN_OUT);
            expect(await dsTokenMock.balanceOf(investor.address)).to.equal(expected);
        });

        it('reverts InsufficientAssetLiquidity when the adapter is rate-limited below the quote, despite a funded custodian', async function () {
            const ctx = await loadFixture(deployOnRampExternalAssetProviderWithPsmAdapter);
            const { onRamp, assetProvider, dsTokenMock, assetCustodian, investor } = ctx;
            const gross = 1_000_000_000n;
            // Custodian holds twice the quote, but the adapter reports one unit less than the quote:
            // capacity is the binding constraint, not inventory.
            const expected = (await prepareSwapViaAdapter(ctx, gross, 0n, gross * 2n)).expected;
            await ctx.psmAdapterMock.setAvailableAsset(expected - 1n);

            await expect(onRamp.connect(investor).swap(gross, MIN_OUT))
                .revertedWithCustomError(assetProvider, 'InsufficientAssetLiquidity')
                .withArgs(expected, expected - 1n);
            expect(await dsTokenMock.balanceOf(assetCustodian.address)).to.equal(gross * 2n);
        });

        it('reverts InsufficientAssetLiquidity when the adapter reports zero capacity', async function () {
            const ctx = await loadFixture(deployOnRampExternalAssetProviderWithPsmAdapter);
            const { onRamp, assetProvider, investor } = ctx;
            const gross = 1_000_000_000n;
            const { expected } = await prepareSwapViaAdapter(ctx, gross, 0n, gross, 0n);

            await expect(onRamp.connect(investor).swap(gross, MIN_OUT))
                .revertedWithCustomError(assetProvider, 'InsufficientAssetLiquidity')
                .withArgs(expected, 0n);
        });

        it('reverts when the adapter reports capacity it cannot actually deliver (custodian short)', async function () {
            const ctx = await loadFixture(deployOnRampExternalAssetProviderWithPsmAdapter);
            const { onRamp, investor } = ctx;
            const gross = 1_000_000_000n;
            // availableAsset() is an optimistic upper bound: the hard guarantee is the transfer itself,
            // which reverts when the send custodian cannot cover the delivery.
            const { expected } = await prepareSwapViaAdapter(ctx, gross, 0n, gross / 2n, gross);
            expect(await ctx.assetProvider.availableAsset()).to.be.greaterThan(expected - 1n);

            await expect(onRamp.connect(investor).swap(gross, MIN_OUT)).revertedWithCustomError(
                ctx.dsTokenMock,
                'ERC20InsufficientAllowance',
            );
        });
    });

    describe('Transfer modes (exact 1:1 delivery)', function () {
        it('two-step (default) delivers exactly the NAV amount via the on-ramp, no dust', async function () {
            const ctx = await loadFixture(deployOnRampExternalAssetProvider);
            const { onRamp, assetProvider, usdcMock, dsTokenMock, groveBasinMock, investor } = ctx;
            const gross = 1_000_000_000n;
            const { expected, net } = await prepareSwap(ctx, gross, 0n);

            await onRamp.connect(investor).swap(gross, MIN_OUT);

            expect(await dsTokenMock.balanceOf(investor.address)).to.equal(expected);
            // asset routed Grove Basin -> on-ramp -> investor; nothing stranded anywhere.
            expect(await dsTokenMock.balanceOf(await onRamp.getAddress())).to.equal(0n);
            expect(await dsTokenMock.balanceOf(await assetProvider.getAddress())).to.equal(0n);
            // Grove Basin consumed exactly the net USDC; provider keeps no treasury.
            expect(await usdcMock.balanceOf(await groveBasinMock.getAddress())).to.equal(net);
            expect(await usdcMock.balanceOf(await assetProvider.getAddress())).to.equal(0n);
        });

    });

    describe('Swap (happy path, 1:1 peg)', function () {
        const cases = [
            { label: '6x6', fixture: deployOnRampExternalAssetProvider, lDec: 6 },
            { label: '6x18', fixture: deployOnRampExternalAssetProvider6x18, lDec: 18 },
            { label: '18x6', fixture: deployOnRampExternalAssetProvider18x6, lDec: 6 },
        ];

        for (const c of cases) {
            it(`delivers the exact asset and consumes the net USDC (${c.label})`, async function () {
                const ctx = await loadFixture(c.fixture);
                const { onRamp, assetProvider, usdcMock, dsTokenMock, groveBasinMock, investor } = ctx;

                const gross = 1_000n * 10n ** BigInt(c.lDec);
                const { expected, net } = await prepareSwap(ctx, gross, 0n);

                await expect(onRamp.connect(investor).swap(gross, MIN_OUT)).to.emit(onRamp, 'Swap');

                expect(await dsTokenMock.balanceOf(investor.address)).to.equal(expected);
                expect(await usdcMock.balanceOf(await groveBasinMock.getAddress())).to.equal(net);
                expect(await usdcMock.balanceOf(await assetProvider.getAddress())).to.equal(0n);
            });
        }
    });

    describe('Swap with fees', function () {
        for (const fee of FEE_CASES) {
            it(`handles fee ${fee.label}`, async function () {
                const ctx = await deployOnRampExternalAssetProvider(6, 6, fee.numerator);
                const { onRamp, usdcMock, dsTokenMock, groveBasinMock, investor } = ctx;

                const gross = 1_000_000_000n; // 1000 USDC; net > 0 even at 99.999999%
                const expectedFee = calcFee(gross, fee.numerator);
                const { net, expected } = await prepareSwap(ctx, gross, fee.numerator);
                expect((await onRamp.calculateDsTokenAmount(gross))[2]).to.equal(expectedFee);

                await onRamp.connect(investor).swap(gross, MIN_OUT);

                expect(await usdcMock.balanceOf(FEE_COLLECTOR)).to.equal(expectedFee);
                expect(await usdcMock.balanceOf(await groveBasinMock.getAddress())).to.equal(net);
                expect(await dsTokenMock.balanceOf(investor.address)).to.equal(expected);
            });
        }
    });

    describe('Swap binding (donation resilience)', function () {
        it('ignores a liquidity donation to the provider: swap succeeds and the donation is retained', async function () {
            const ctx = await loadFixture(deployOnRampExternalAssetProvider);
            const { onRamp, assetProvider, usdcMock, dsTokenMock, groveBasinMock, investor, stranger } = ctx;

            const gross = 1_000_000_000n;
            const { expected, net } = await prepareSwap(ctx, gross, 0n);

            // An arbitrary (non-investor) address donates USDC to the provider before the swap.
            const DONATION = 1_000_000n; // 1 USDC
            await usdcMock.mint(stranger.address, DONATION);
            await usdcMock.connect(stranger).transfer(await assetProvider.getAddress(), DONATION);

            // The swap is bound to the net liquidity (not the on-hand balance), so it still succeeds
            // and delivers exactly the expected asset amount.
            await onRamp.connect(investor).swap(gross, MIN_OUT);
            expect(await dsTokenMock.balanceOf(investor.address)).to.equal(expected);

            // Only the net was swapped into Grove Basin; the donation stays on the provider (recoverable
            // via rescueTokens), never swept into the buyer's subscription.
            expect(await usdcMock.balanceOf(await groveBasinMock.getAddress())).to.equal(net);
            expect(await usdcMock.balanceOf(await assetProvider.getAddress())).to.equal(DONATION);
        });

        it('remains live for subsequent subscriptions after a donation (no permanent brick)', async function () {
            const ctx = await loadFixture(deployOnRampExternalAssetProvider);
            const { onRamp, assetProvider, usdcMock, dsTokenMock, groveBasinMock, investor, stranger } = ctx;

            const gross = 1_000_000_000n;
            const { expected } = await prepareSwap(ctx, gross, 0n);

            // Fund a second subscription: extra asset in Grove Basin (with the matching capacity)
            // + extra USDC and a 2x approval.
            await dsTokenMock.mint(await groveBasinMock.getAddress(), expected);
            await groveBasinMock.setAvailableAsset(expected * 2n);
            await usdcMock.mint(investor.address, gross);
            await usdcMock.connect(investor).approve(await onRamp.getAddress(), gross * 2n);

            const DONATION = 7n;
            await usdcMock.mint(stranger.address, DONATION);
            await usdcMock.connect(stranger).transfer(await assetProvider.getAddress(), DONATION);

            await onRamp.connect(investor).swap(gross, MIN_OUT);
            await onRamp.connect(investor).swap(gross, MIN_OUT);

            expect(await dsTokenMock.balanceOf(investor.address)).to.equal(expected * 2n);
            expect(await usdcMock.balanceOf(await assetProvider.getAddress())).to.equal(DONATION);
        });
    });

    describe('rescueTokens', function () {
        it('lets the admin recover a donation and reverts for a non-admin caller', async function () {
            const ctx = await loadFixture(deployOnRampExternalAssetProvider);
            const { assetProvider, usdcMock, stranger } = ctx;
            const DONATION = 1_234n;
            await usdcMock.mint(await assetProvider.getAddress(), DONATION);

            await expect(
                assetProvider.connect(stranger).rescueTokens(await usdcMock.getAddress(), stranger.address, DONATION),
            ).revertedWithCustomError(assetProvider, 'AccessControlUnauthorizedAccount');

            await expect(assetProvider.rescueTokens(await usdcMock.getAddress(), stranger.address, DONATION))
                .to.emit(assetProvider, 'TokensRescued')
                .withArgs(await usdcMock.getAddress(), stranger.address, DONATION);
            expect(await usdcMock.balanceOf(stranger.address)).to.equal(DONATION);
            expect(await usdcMock.balanceOf(await assetProvider.getAddress())).to.equal(0n);
        });

        it('reverts when rescuing to the zero address', async function () {
            const { assetProvider, usdcMock } = await loadFixture(deployOnRampExternalAssetProvider);
            await expect(
                assetProvider.rescueTokens(await usdcMock.getAddress(), hre.ethers.ZeroAddress, 0n),
            ).revertedWithCustomError(assetProvider, 'NonZeroAddressError');
        });
    });

    describe('Grove Basin quote within band is delivered (no dust)', function () {
        // The whole point of quoting from Grove Basin: a benign NAV/Grove Basin divergence (within the
        // tolerance band) is delivered to the investor instead of reverting. A 0.1% Grove Basin fee is
        // well inside the default 1% band.
        const GB_FEE_BPS = 10n; // 0.1%
        const withGbFee = (expected: bigint) => expected - (expected * GB_FEE_BPS + 9_999n) / 10_000n;

        it('two-step delivers the Grove Basin amount (NAV minus a 0.1% Grove Basin fee), no dust', async function () {
            const ctx = await loadFixture(deployOnRampExternalAssetProvider);
            const { onRamp, assetProvider, usdcMock, dsTokenMock, groveBasinMock, investor } = ctx;
            const gross = 1_000_000_000n;
            const { expected, net } = await prepareSwap(ctx, gross, 0n);
            await groveBasinMock.setRedemptionFeeBps(GB_FEE_BPS);
            const delivered = withGbFee(expected);

            await onRamp.connect(investor).swap(gross, MIN_OUT);

            // Investor receives the real Grove Basin output; nothing stranded on the on-ramp/provider.
            expect(await dsTokenMock.balanceOf(investor.address)).to.equal(delivered);
            expect(await dsTokenMock.balanceOf(await onRamp.getAddress())).to.equal(0n);
            expect(await dsTokenMock.balanceOf(await assetProvider.getAddress())).to.equal(0n);
            expect(await usdcMock.balanceOf(await groveBasinMock.getAddress())).to.equal(net);
            expect(await usdcMock.balanceOf(await assetProvider.getAddress())).to.equal(0n);
        });


        // Mode B analog: in the old swapExactOut design a Grove Basin quote *better* than the NAV
        // (Grove needing less input than the settled balance) reverted with LiquidityNotFullyConsumed,
        // even inside the tolerance band. The exact-in binding has no leftover check, so an
        // above-parity quote inside the band is delivered straight to the investor.
        it('delivers when Grove Basin quotes 0.5% above NAV, inside the band (no LiquidityNotFullyConsumed)', async function () {
            const ctx = await loadFixture(deployOnRampExternalAssetProvider);
            const { onRamp, assetProvider, usdcMock, dsTokenMock, groveBasinMock, investor } = ctx;
            const gross = 1_000_000_000n;
            const net = gross; // 0% Securitize fee => net == gross
            // Grove Basin quotes 0.5% MORE asset than the NAV parity — well within the 1% band.
            const delivered = (net * 1_005n) / 1_000n;
            await prepareSwap(ctx, gross, 0n, delivered);
            await setGbPreviewFactor(groveBasinMock, 1_005n, 1_000n);

            await onRamp.connect(investor).swap(gross, MIN_OUT);

            expect(await dsTokenMock.balanceOf(investor.address)).to.equal(delivered);
            expect(await dsTokenMock.balanceOf(await onRamp.getAddress())).to.equal(0n);
            expect(await dsTokenMock.balanceOf(await assetProvider.getAddress())).to.equal(0n);
            expect(await usdcMock.balanceOf(await groveBasinMock.getAddress())).to.equal(net);
            expect(await usdcMock.balanceOf(await assetProvider.getAddress())).to.equal(0n);
        });

        // Exact band edges: the cross-check reverts on `gbPreview < minBand` / `gbPreview > maxBand`,
        // so a quote landing *exactly* on either edge must still be accepted and delivered. With
        // parity decimals the internal NAV quote equals `net`, so previewFactor (DENOM ∓ tol)/DENOM
        // places the Grove Basin quote precisely on minBand/maxBand.
        it('delivers at exactly the lower band edge (gbPreview == minBand)', async function () {
            const ctx = await loadFixture(deployOnRampExternalAssetProvider);
            const { onRamp, assetProvider, usdcMock, dsTokenMock, groveBasinMock, investor } = ctx;
            const gross = 1_000_000_000n;
            const net = gross;
            const edgeNumerator = TOLERANCE_DENOMINATOR - DEFAULT_RATE_TOLERANCE; // 99_000 (-1%)
            const delivered = (net * edgeNumerator) / TOLERANCE_DENOMINATOR; // == minBand (floor)
            await prepareSwap(ctx, gross, 0n, delivered);
            await setGbPreviewFactor(groveBasinMock, edgeNumerator, TOLERANCE_DENOMINATOR);

            await onRamp.connect(investor).swap(gross, MIN_OUT);

            expect(await dsTokenMock.balanceOf(investor.address)).to.equal(delivered);
            expect(await dsTokenMock.balanceOf(await onRamp.getAddress())).to.equal(0n);
            expect(await dsTokenMock.balanceOf(await assetProvider.getAddress())).to.equal(0n);
            expect(await usdcMock.balanceOf(await groveBasinMock.getAddress())).to.equal(net);
            expect(await usdcMock.balanceOf(await assetProvider.getAddress())).to.equal(0n);
        });

        it('delivers at exactly the upper band edge (gbPreview == maxBand)', async function () {
            const ctx = await loadFixture(deployOnRampExternalAssetProvider);
            const { onRamp, assetProvider, usdcMock, dsTokenMock, groveBasinMock, investor } = ctx;
            const gross = 1_000_000_000n;
            const net = gross;
            const edgeNumerator = TOLERANCE_DENOMINATOR + DEFAULT_RATE_TOLERANCE; // 101_000 (+1%)
            const delivered = (net * edgeNumerator) / TOLERANCE_DENOMINATOR; // == maxBand (floor)
            await prepareSwap(ctx, gross, 0n, delivered);
            await setGbPreviewFactor(groveBasinMock, edgeNumerator, TOLERANCE_DENOMINATOR);

            await onRamp.connect(investor).swap(gross, MIN_OUT);

            expect(await dsTokenMock.balanceOf(investor.address)).to.equal(delivered);
            expect(await dsTokenMock.balanceOf(await onRamp.getAddress())).to.equal(0n);
            expect(await dsTokenMock.balanceOf(await assetProvider.getAddress())).to.equal(0n);
            expect(await usdcMock.balanceOf(await groveBasinMock.getAddress())).to.equal(net);
            expect(await usdcMock.balanceOf(await assetProvider.getAddress())).to.equal(0n);
        });
    });

    describe('NAV cross-check (rate band) & execution floor', function () {
        it('reverts above the band when Grove Basin overprices the asset (MaxRateDivergenceError)', async function () {
            const ctx = await loadFixture(deployOnRampExternalAssetProvider);
            const { onRamp, assetProvider, groveBasinMock, investor } = ctx;
            const gross = 1_000_000_000n;
            await prepareSwap(ctx, gross, 0n);
            // previewFactor 2/1 => Grove Basin quote is 2x the NAV, far above the 1% band.
            await setGbPreviewFactor(groveBasinMock, 2n, 1n);
            await expect(onRamp.connect(investor).swap(gross, MIN_OUT)).revertedWithCustomError(
                assetProvider,
                'MaxRateDivergenceError',
            );
        });

        it('reverts below the band when Grove Basin underprices the asset (MinRateDivergenceError)', async function () {
            const ctx = await loadFixture(deployOnRampExternalAssetProvider);
            const { onRamp, assetProvider, groveBasinMock, investor } = ctx;
            const gross = 1_000_000_000n;
            await prepareSwap(ctx, gross, 0n);
            // previewFactor 1/2 => Grove Basin quote is half the NAV, far below the 1% band.
            await setGbPreviewFactor(groveBasinMock, 1n, 2n);
            await expect(onRamp.connect(investor).swap(gross, MIN_OUT)).revertedWithCustomError(
                assetProvider,
                'MinRateDivergenceError',
            );
        });

        // Tight boundary complement to the exact-edge delivery tests: one unit past the edge reverts.
        // With parity decimals the internal NAV quote equals `net`, so minBand == net*(DENOM-tol)/DENOM.
        // Quoting exactly minBand - 1 must fall out of the band.
        it('reverts one unit below the lower band edge (gbPreview == minBand - 1)', async function () {
            const ctx = await loadFixture(deployOnRampExternalAssetProvider);
            const { onRamp, assetProvider, groveBasinMock, investor } = ctx;
            const gross = 1_000_000_000n;
            const net = gross;
            await prepareSwap(ctx, gross, 0n);
            const minBand = (net * (TOLERANCE_DENOMINATOR - DEFAULT_RATE_TOLERANCE)) / TOLERANCE_DENOMINATOR;
            // previewFactor (minBand - 1)/net => gbPreview == minBand - 1, just outside the band.
            await setGbPreviewFactor(groveBasinMock, minBand - 1n, net);
            await expect(onRamp.connect(investor).swap(gross, MIN_OUT)).revertedWithCustomError(
                assetProvider,
                'MinRateDivergenceError',
            );
        });

        it('reverts one unit above the upper band edge (gbPreview == maxBand + 1)', async function () {
            const ctx = await loadFixture(deployOnRampExternalAssetProvider);
            const { onRamp, assetProvider, groveBasinMock, investor } = ctx;
            const gross = 1_000_000_000n;
            const net = gross;
            await prepareSwap(ctx, gross, 0n);
            const maxBand = (net * (TOLERANCE_DENOMINATOR + DEFAULT_RATE_TOLERANCE)) / TOLERANCE_DENOMINATOR;
            // previewFactor (maxBand + 1)/net => gbPreview == maxBand + 1, just outside the band.
            await setGbPreviewFactor(groveBasinMock, maxBand + 1n, net);
            await expect(onRamp.connect(investor).swap(gross, MIN_OUT)).revertedWithCustomError(
                assetProvider,
                'MaxRateDivergenceError',
            );
        });

        it('reverts when execution slips below the quoted floor (AmountOutTooLow)', async function () {
            const ctx = await loadFixture(deployOnRampExternalAssetProvider);
            const { onRamp, groveBasinMock, investor } = ctx;
            const gross = 1_000_000_000n;
            await prepareSwap(ctx, gross, 0n);
            // Preview matches the quote (passes binding & band) but execution delivers 99% of it, so
            // Grove Basin's native minAmountOut floor (== the quoted amount) reverts the swap.
            await groveBasinMock.setOutputFactor(99n, 100n);
            await expect(onRamp.connect(investor).swap(gross, MIN_OUT)).revertedWithCustomError(
                groveBasinMock,
                'AmountOutTooLow',
            );
        });
    });

    // ─────────────────────────────────────────────────────────────────────────
    // Grove Basin fee vs rate tolerance — operational configuration (mitigation "option A")
    //
    // _validateRateBand compares the *pre-fee* NAV (_assetForLiquidity) against Grove Basin's
    // *net-of-fee* preview, so a Grove Basin purchase fee consumes the lower side of the band. When
    // the fee approaches/exceeds rateTolerance, legitimate subscriptions revert with
    // MinRateDivergenceError even though the rates are aligned. The operational mitigation is to keep
    // rateTolerance >= expectedGroveFee + margin. These tests pin both the failure and the fix.
    // ─────────────────────────────────────────────────────────────────────────
    describe('Grove Basin fee vs rate tolerance (operational configuration)', function () {
        const GB_FEE_BPS = 200n; // 2% Grove Basin purchase fee — above the default 1% band

        it('reverts with MinRateDivergenceError when the Grove fee exceeds the default tolerance', async function () {
            const ctx = await loadFixture(deployOnRampExternalAssetProvider);
            const { onRamp, assetProvider, groveBasinMock, investor } = ctx;
            const gross = 1_000_000_000n;
            await prepareSwap(ctx, gross, 0n);
            // The fee (net-of-fee preview) drops the Grove quote below the 1% lower band.
            await groveBasinMock.setRedemptionFeeBps(GB_FEE_BPS);
            await expect(onRamp.connect(investor).swap(gross, MIN_OUT)).revertedWithCustomError(
                assetProvider,
                'MinRateDivergenceError',
            );
        });

        it('completes the subscription after raising rateTolerance above the Grove fee + margin', async function () {
            const ctx = await loadFixture(deployOnRampExternalAssetProvider);
            const { onRamp, assetProvider, dsTokenMock, groveBasinMock, investor } = ctx;
            const gross = 1_000_000_000n;
            const { expected } = await prepareSwap(ctx, gross, 0n);
            await groveBasinMock.setRedemptionFeeBps(GB_FEE_BPS);
            // Widen the band to 3% (2% fee + 1% margin), the documented "option A" mitigation.
            await assetProvider.setRateTolerance(3_000n);

            const delivered = expected - (expected * GB_FEE_BPS + 9_999n) / 10_000n; // net of the ceil fee

            await onRamp.connect(investor).swap(gross, MIN_OUT);
            expect(await dsTokenMock.balanceOf(investor.address)).to.equal(delivered);
        });
    });

    describe('Swap liquidity & guards', function () {
        it('reverts when Grove Basin lacks asset (InsufficientAssetLiquidity)', async function () {
            const ctx = await loadFixture(deployOnRampExternalAssetProvider);
            const { onRamp, assetProvider, investor } = ctx;
            const gross = 1_000_000_000n;
            const { expected } = await prepareSwap(ctx, gross, 0n, 0n); // fund no asset
            await expect(onRamp.connect(investor).swap(gross, MIN_OUT))
                .revertedWithCustomError(assetProvider, 'InsufficientAssetLiquidity')
                .withArgs(expected, 0n);
        });

        it('reverts on slippage when minOut exceeds the NAV quote', async function () {
            const ctx = await loadFixture(deployOnRampExternalAssetProvider);
            const { onRamp, investor } = ctx;
            const gross = 1_000_000_000n;
            const { expected } = await prepareSwap(ctx, gross, 0n);
            await expect(onRamp.connect(investor).swap(gross, expected + 1n)).revertedWithCustomError(
                onRamp,
                'SlippageControlError',
            );
        });

        it('reverts when the NAV rate is zero', async function () {
            const ctx = await loadFixture(deployOnRampExternalAssetProvider);
            const { onRamp, investor, zeroRateNavProviderMock } = ctx;
            const gross = 1_000_000_000n;
            await prepareSwap(ctx, gross, 0n);
            await onRamp.updateNavProvider(await zeroRateNavProviderMock.getAddress());
            await expect(onRamp.connect(investor).swap(gross, MIN_OUT)).revertedWithCustomError(
                onRamp,
                'NonZeroNavRateError',
            );
        });

        it('reverts when the provider is paused', async function () {
            const ctx = await loadFixture(deployOnRampExternalAssetProvider);
            const { onRamp, assetProvider, investor } = ctx;
            const gross = 1_000_000_000n;
            await prepareSwap(ctx, gross, 0n);
            await assetProvider.pause();
            await expect(onRamp.connect(investor).swap(gross, MIN_OUT)).revertedWithCustomError(
                assetProvider,
                'EnforcedPause',
            );
        });
    });

    describe('updateCustodianWallet (custodian fixed to the provider)', function () {
        it('reverts for the admin and keeps the provider as custodian', async function () {
            const { onRamp, stranger } = await loadFixture(deployOnRampExternalAssetProvider);
            const custodianBefore = await onRamp.custodianWallet();
            await expect(onRamp.updateCustodianWallet(stranger.address)).revertedWithCustomError(
                onRamp,
                'CustodianWalletUpdateNotSupported',
            );
            expect(await onRamp.custodianWallet()).to.equal(custodianBefore);
        });

        it('reverts for a non-admin caller (unconditional, before any role check)', async function () {
            const { onRamp, stranger } = await loadFixture(deployOnRampExternalAssetProvider);
            await expect(
                onRamp.connect(stranger).updateCustodianWallet(stranger.address),
            ).revertedWithCustomError(onRamp, 'CustodianWalletUpdateNotSupported');
        });
    });

    describe('updateBridgeParams (bridge mode disabled)', function () {
        it('reverts for the admin: bridge mode is incompatible with the same-chain provider', async function () {
            const { onRamp, groveBasinMock } = await loadFixture(deployOnRampExternalAssetProvider);
            await expect(onRamp.updateBridgeParams(1, await groveBasinMock.getAddress())).revertedWithCustomError(
                onRamp,
                'BridgeModeNotSupported',
            );
            // Even a zero-address "reset" is rejected outright.
            await expect(onRamp.updateBridgeParams(0, hre.ethers.ZeroAddress)).revertedWithCustomError(
                onRamp,
                'BridgeModeNotSupported',
            );
        });

        it('reverts for a non-admin caller (unconditional, before any role check)', async function () {
            const { onRamp, stranger } = await loadFixture(deployOnRampExternalAssetProvider);
            await expect(
                onRamp.connect(stranger).updateBridgeParams(1, stranger.address),
            ).revertedWithCustomError(onRamp, 'BridgeModeNotSupported');
        });

        it('leaves bridge params at their disabled default after a rejected call', async function () {
            const { onRamp, groveBasinMock } = await loadFixture(deployOnRampExternalAssetProvider);
            expect(await onRamp.bridgeChainId()).to.equal(0);
            expect(await onRamp.USDCBridge()).to.equal(hre.ethers.ZeroAddress);

            await expect(onRamp.updateBridgeParams(1, await groveBasinMock.getAddress())).revertedWithCustomError(
                onRamp,
                'BridgeModeNotSupported',
            );

            // State is untouched, so _executeLiquidityTransfer keeps settling on the provider.
            expect(await onRamp.bridgeChainId()).to.equal(0);
            expect(await onRamp.USDCBridge()).to.equal(hre.ethers.ZeroAddress);
        });

        it('subscriptions keep working after a rejected bridge-enable attempt (net settles same-chain)', async function () {
            const ctx = await loadFixture(deployOnRampExternalAssetProvider);
            const { onRamp, assetProvider, usdcMock, dsTokenMock, groveBasinMock, investor } = ctx;
            const gross = 1_000_000_000n;
            const { expected, net } = await prepareSwap(ctx, gross, 0n);

            await expect(onRamp.updateBridgeParams(1, await groveBasinMock.getAddress())).revertedWithCustomError(
                onRamp,
                'BridgeModeNotSupported',
            );

            // Because bridge mode never turned on, the net still settles on the provider and the swap
            // succeeds exactly as in the happy path.
            await onRamp.connect(investor).swap(gross, MIN_OUT);
            expect(await dsTokenMock.balanceOf(investor.address)).to.equal(expected);
            expect(await usdcMock.balanceOf(await groveBasinMock.getAddress())).to.equal(net);
            expect(await usdcMock.balanceOf(await assetProvider.getAddress())).to.equal(0n);
        });
    });

    describe('supplyExactIn direct access', function () {
        it('reverts for non on-ramp callers', async function () {
            const { assetProvider, stranger, investor } = await loadFixture(deployOnRampExternalAssetProvider);
            await expect(
                assetProvider.connect(stranger).supplyExactIn(investor.address, 1n, 1n),
            ).revertedWithCustomError(assetProvider, 'UnauthorizedAccount');
        });

        it('reverts with ZeroAmountToSwap when the net liquidity is zero', async function () {
            const { onRamp, assetProvider, investor } = await loadFixture(deployOnRampExternalAssetProvider);
            const onRampAddress = await onRamp.getAddress();
            await hre.network.provider.send('hardhat_setBalance', [onRampAddress, '0x56BC75E2D63100000']);
            const onRampSigner = await hre.ethers.getImpersonatedSigner(onRampAddress);
            await expect(
                assetProvider.connect(onRampSigner).supplyExactIn(investor.address, 0n, 0n),
            ).revertedWithCustomError(assetProvider, 'ZeroAmountToSwap');
        });

        it('reverts with InsufficientLiquidityToSwap when the provider holds less than the net', async function () {
            const { onRamp, assetProvider, usdcMock, investor } = await loadFixture(deployOnRampExternalAssetProvider);
            await usdcMock.mint(await assetProvider.getAddress(), 500_000n);
            const onRampAddress = await onRamp.getAddress();
            await hre.network.provider.send('hardhat_setBalance', [onRampAddress, '0x56BC75E2D63100000']);
            const onRampSigner = await hre.ethers.getImpersonatedSigner(onRampAddress);
            await expect(assetProvider.connect(onRampSigner).supplyExactIn(investor.address, 1_000_000n, 1_000_000n))
                .revertedWithCustomError(assetProvider, 'InsufficientLiquidityToSwap')
                .withArgs(1_000_000n, 500_000n);
        });

        it('reverts with NonZeroNavRateError when the NAV rate is zero', async function () {
            const { onRamp, assetProvider, usdcMock, navProviderMock, investor } = await loadFixture(
                deployOnRampExternalAssetProvider,
            );
            // Fund the provider directly and drive supplyExactIn as the on-ramp with a zero NAV rate so
            // the provider's NAV cross-check (_assetForLiquidity) hits its guard. The expected amount
            // must match the Grove Basin quote for the net (1:1 parity) so the binding passes first and
            // execution reaches the NAV band.
            await usdcMock.mint(await assetProvider.getAddress(), 1_000_000n);
            await navProviderMock.setRate(0);

            const onRampAddress = await onRamp.getAddress();
            await hre.network.provider.send('hardhat_setBalance', [onRampAddress, '0x56BC75E2D63100000']);
            const onRampSigner = await hre.ethers.getImpersonatedSigner(onRampAddress);
            await expect(
                assetProvider.connect(onRampSigner).supplyExactIn(investor.address, 1_000_000n, 1_000_000n),
            ).revertedWithCustomError(assetProvider, 'NonZeroNavRateError');
        });

        it('reverts with ZeroAmountToSwap when the Grove Basin quote floors to zero', async function () {
            // Dust-sized subscription: the Grove Basin quote floors to 0, so the expected amount forwarded
            // as Grove Basin's minAmountOut would also be 0, silently removing the swap floor. The
            // provider-level guard rejects it up front instead (without the guard this would reach the NAV
            // band and revert with MinRateDivergenceError).
            const { onRamp, assetProvider, usdcMock, dsTokenMock, groveBasinMock, investor } = await loadFixture(
                deployOnRampExternalAssetProvider,
            );
            await usdcMock.mint(await assetProvider.getAddress(), 1_000_000n);

            // Force the Grove Basin quote to floor to zero (numerator = 0).
            await setGbPreviewFactor(groveBasinMock, 0n, 1n);
            expect(
                await groveBasinMock.previewSwapExactIn(
                    await usdcMock.getAddress(),
                    await dsTokenMock.getAddress(),
                    1_000_000n,
                ),
            ).to.equal(0n);

            const onRampAddress = await onRamp.getAddress();
            await hre.network.provider.send('hardhat_setBalance', [onRampAddress, '0x56BC75E2D63100000']);
            const onRampSigner = await hre.ethers.getImpersonatedSigner(onRampAddress);
            await expect(
                assetProvider.connect(onRampSigner).supplyExactIn(investor.address, 1_000_000n, 0n),
            ).revertedWithCustomError(assetProvider, 'ZeroAmountToSwap');
        });

        it('reverts with UnexpectedSwapOutputError on an inconsistent expected amount', async function () {
            const { onRamp, assetProvider, usdcMock, investor } = await loadFixture(deployOnRampExternalAssetProvider);
            await usdcMock.mint(await assetProvider.getAddress(), 1_000_000n);
            const onRampAddress = await onRamp.getAddress();
            await hre.network.provider.send('hardhat_setBalance', [onRampAddress, '0x56BC75E2D63100000']);
            const onRampSigner = await hre.ethers.getImpersonatedSigner(onRampAddress);
            // net = 1e6 → Grove 1:1 preview = 1e6; passing a mismatched expected reverts before the swap.
            await expect(assetProvider.connect(onRampSigner).supplyExactIn(investor.address, 1_000_000n, 1_000_001n))
                .revertedWithCustomError(assetProvider, 'UnexpectedSwapOutputError')
                .withArgs(1_000_001n, 1_000_000n);
        });

        it('disables the legacy balance-based supplyTo entrypoint', async function () {
            const { assetProvider, investor } = await loadFixture(deployOnRampExternalAssetProvider);
            await expect(assetProvider.supplyTo(investor.address, 1n)).revertedWithCustomError(
                assetProvider,
                'DirectSupplyNotSupported',
            );
        });
    });
});
