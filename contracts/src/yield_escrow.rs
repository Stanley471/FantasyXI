use soroban_sdk::{contractclient, contracterror, contracttype, symbol_short, token, Address, Env};

use crate::{
    DataKey, EscrowError, INSTANCE_BUMP_AMOUNT, INSTANCE_LIFETIME_THRESHOLD,
    PERSISTENT_BUMP_AMOUNT, PERSISTENT_LIFETIME_THRESHOLD,
};

/// Reserve ratio is expressed in basis points of total season principal.
pub const MAX_RESERVE_BPS: u32 = 10_000;

#[contracterror]
#[derive(Copy, Clone, Debug, Eq, PartialEq, PartialOrd, Ord)]
#[repr(u32)]
pub enum YieldEscrowError {
    NotInitialized = 2,
    InvalidAmount = 8,
    NotAuthorized = 10,
    ContractPaused = 14,
    YieldAdapterDisabled = 101,
    YieldSeasonNotFound = 102,
    YieldSeasonExists = 103,
    YieldSeasonClosed = 104,
    InvalidReserveBps = 105,
    VaultReturnShortfall = 106,
    InvalidYieldVault = 107,
}

impl From<EscrowError> for YieldEscrowError {
    fn from(error: EscrowError) -> Self {
        match error {
            EscrowError::NotInitialized => Self::NotInitialized,
            EscrowError::InvalidAmount => Self::InvalidAmount,
            EscrowError::NotAuthorized => Self::NotAuthorized,
            EscrowError::ContractPaused | EscrowError::LeagueFrozen => Self::ContractPaused,
            _ => Self::InvalidAmount,
        }
    }
}

/// Optional DeFi vault configuration for idle season escrow funds.
#[contracttype]
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct YieldAdapterConfig {
    pub enabled: bool,
    pub vault: Option<Address>,
    pub reserve_bps: u32,
}

/// Principal and yield accounting for one season's escrow sleeve.
#[contracttype]
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct YieldSeasonState {
    pub asset: Address,
    pub total_principal: i128,
    pub idle_principal: i128,
    pub deployed_principal: i128,
    pub realized_yield: i128,
    pub closed: bool,
    pub opened_at: u64,
}

/// Minimal interface implemented by a Stellar DeFi vault adapter.
///
/// The season escrow transfers `amount` of `asset` to the vault before calling
/// `deposit`, and expects `withdraw` to send the withdrawn asset back to
/// `recipient`.
#[contractclient(name = "YieldVaultClient")]
pub trait YieldVault {
    fn deposit(env: Env, asset: Address, amount: i128, season_id: u64) -> i128;
    fn withdraw(env: Env, asset: Address, amount: i128, recipient: Address, season_id: u64)
        -> i128;
    fn total_assets(env: Env, asset: Address, season_id: u64) -> i128;
}

fn checked_add(left: i128, right: i128) -> Result<i128, YieldEscrowError> {
    left.checked_add(right)
        .ok_or(YieldEscrowError::InvalidAmount)
}

fn checked_sub(left: i128, right: i128) -> Result<i128, YieldEscrowError> {
    left.checked_sub(right)
        .ok_or(YieldEscrowError::InvalidAmount)
}

fn load_config(env: &Env) -> Option<YieldAdapterConfig> {
    env.storage().instance().get(&DataKey::YieldAdapterConfig)
}

fn load_season(env: &Env, season_id: u64) -> Result<YieldSeasonState, YieldEscrowError> {
    let key = DataKey::YieldSeason(season_id);
    let season: YieldSeasonState = env
        .storage()
        .persistent()
        .get(&key)
        .ok_or(YieldEscrowError::YieldSeasonNotFound)?;
    env.storage().persistent().extend_ttl(
        &key,
        PERSISTENT_LIFETIME_THRESHOLD,
        PERSISTENT_BUMP_AMOUNT,
    );
    Ok(season)
}

fn save_season(env: &Env, season_id: u64, season: &YieldSeasonState) {
    let key = DataKey::YieldSeason(season_id);
    env.storage().persistent().set(&key, season);
    env.storage().persistent().extend_ttl(
        &key,
        PERSISTENT_LIFETIME_THRESHOLD,
        PERSISTENT_BUMP_AMOUNT,
    );
}

fn configured_vault(config: &YieldAdapterConfig) -> Result<Address, YieldEscrowError> {
    if !config.enabled {
        return Err(YieldEscrowError::YieldAdapterDisabled);
    }
    config
        .vault
        .clone()
        .ok_or(YieldEscrowError::InvalidYieldVault)
}

fn ensure_open(season: &YieldSeasonState) -> Result<(), YieldEscrowError> {
    if season.closed {
        return Err(YieldEscrowError::YieldSeasonClosed);
    }
    Ok(())
}

/// Configures the optional yield adapter. Passing `enabled = false` or
/// `vault = None` keeps all season funds idle in the escrow contract.
pub fn configure_yield_adapter(
    env: &Env,
    vault: Option<Address>,
    reserve_bps: u32,
    enabled: bool,
) -> Result<(), YieldEscrowError> {
    if reserve_bps > MAX_RESERVE_BPS {
        return Err(YieldEscrowError::InvalidReserveBps);
    }
    if enabled && vault.is_none() {
        return Err(YieldEscrowError::InvalidYieldVault);
    }
    if let Some(vault_address) = vault.as_ref() {
        if vault_address == &env.current_contract_address() {
            return Err(YieldEscrowError::InvalidYieldVault);
        }
    }

    let config = YieldAdapterConfig {
        enabled,
        vault: vault.clone(),
        reserve_bps,
    };
    env.storage()
        .instance()
        .set(&DataKey::YieldAdapterConfig, &config);
    env.storage()
        .instance()
        .extend_ttl(INSTANCE_LIFETIME_THRESHOLD, INSTANCE_BUMP_AMOUNT);
    env.events()
        .publish((symbol_short!("y_cfg"),), (vault, reserve_bps, enabled));
    Ok(())
}

pub fn get_yield_adapter_config(env: &Env) -> Option<YieldAdapterConfig> {
    let config = load_config(env);
    if config.is_some() {
        env.storage()
            .instance()
            .extend_ttl(INSTANCE_LIFETIME_THRESHOLD, INSTANCE_BUMP_AMOUNT);
    }
    config
}

pub fn open_yield_season(
    env: &Env,
    season_id: u64,
    asset: Address,
) -> Result<(), YieldEscrowError> {
    if env
        .storage()
        .persistent()
        .has(&DataKey::YieldSeason(season_id))
    {
        return Err(YieldEscrowError::YieldSeasonExists);
    }

    let season = YieldSeasonState {
        asset: asset.clone(),
        total_principal: 0,
        idle_principal: 0,
        deployed_principal: 0,
        realized_yield: 0,
        closed: false,
        opened_at: env.ledger().timestamp(),
    };
    save_season(env, season_id, &season);
    env.events()
        .publish((symbol_short!("y_open"), season_id), asset);
    Ok(())
}

pub fn fund_yield_season(
    env: &Env,
    admin: &Address,
    season_id: u64,
    amount: i128,
) -> Result<i128, YieldEscrowError> {
    if amount <= 0 {
        return Err(YieldEscrowError::InvalidAmount);
    }
    let mut season = load_season(env, season_id)?;
    ensure_open(&season)?;

    let token_client = token::Client::new(env, &season.asset);
    token_client.transfer(admin, &env.current_contract_address(), &amount);

    season.total_principal = checked_add(season.total_principal, amount)?;
    season.idle_principal = checked_add(season.idle_principal, amount)?;
    save_season(env, season_id, &season);
    env.events().publish(
        (symbol_short!("y_fund"), season_id),
        (admin.clone(), amount, season.total_principal),
    );
    Ok(season.total_principal)
}

/// Routes idle principal above the configured reserve into the DeFi vault.
/// Returns the amount deployed in this call.
pub fn rebalance_yield_season(env: &Env, season_id: u64) -> Result<i128, YieldEscrowError> {
    let config = load_config(env).ok_or(YieldEscrowError::YieldAdapterDisabled)?;
    let vault = configured_vault(&config)?;
    let mut season = load_season(env, season_id)?;
    ensure_open(&season)?;

    let reserve = if season.total_principal > 0 && config.reserve_bps > 0 {
        let numerator = season
            .total_principal
            .checked_mul(config.reserve_bps as i128)
            .ok_or(YieldEscrowError::InvalidAmount)?;
        (numerator - 1) / MAX_RESERVE_BPS as i128 + 1
    } else {
        0
    };
    let available = season.idle_principal - reserve;
    if available <= 0 {
        return Ok(0);
    }

    let token_client = token::Client::new(env, &season.asset);
    token_client.transfer(&env.current_contract_address(), &vault, &available);
    let vault_client = YieldVaultClient::new(env, &vault);
    let _units = vault_client.deposit(&season.asset, &available, &season_id);

    season.idle_principal = checked_sub(season.idle_principal, available)?;
    season.deployed_principal = checked_add(season.deployed_principal, available)?;
    save_season(env, season_id, &season);
    env.events().publish(
        (symbol_short!("y_deploy"), season_id),
        (vault, available, season.deployed_principal),
    );
    Ok(available)
}

/// Pulls principal back from the DeFi vault into the escrow contract. Any amount
/// returned above the principal requested is recorded as realized yield.
pub fn recall_yield_season(
    env: &Env,
    season_id: u64,
    amount: i128,
) -> Result<i128, YieldEscrowError> {
    if amount <= 0 {
        return Err(YieldEscrowError::InvalidAmount);
    }
    let config = load_config(env).ok_or(YieldEscrowError::YieldAdapterDisabled)?;
    let vault = configured_vault(&config)?;
    let mut season = load_season(env, season_id)?;
    ensure_open(&season)?;
    if amount > season.deployed_principal {
        return Err(YieldEscrowError::InvalidAmount);
    }

    let vault_client = YieldVaultClient::new(env, &vault);
    let returned = vault_client.withdraw(
        &season.asset,
        &amount,
        &env.current_contract_address(),
        &season_id,
    );
    if returned < amount {
        return Err(YieldEscrowError::VaultReturnShortfall);
    }

    season.deployed_principal = checked_sub(season.deployed_principal, amount)?;
    season.idle_principal = checked_add(season.idle_principal, amount)?;
    season.realized_yield = checked_add(season.realized_yield, returned - amount)?;
    save_season(env, season_id, &season);
    env.events().publish(
        (symbol_short!("y_recall"), season_id),
        (amount, returned, season.deployed_principal),
    );
    Ok(returned)
}

/// Sweeps realized yield to the treasury while leaving season principal intact.
pub fn sweep_yield_season(
    env: &Env,
    season_id: u64,
    destination: Address,
) -> Result<i128, YieldEscrowError> {
    let mut season = load_season(env, season_id)?;
    ensure_open(&season)?;
    let yield_amount = season.realized_yield;
    if yield_amount <= 0 {
        return Ok(0);
    }

    let token_client = token::Client::new(env, &season.asset);
    token_client.transfer(&env.current_contract_address(), &destination, &yield_amount);
    season.realized_yield = 0;
    save_season(env, season_id, &season);
    env.events().publish(
        (symbol_short!("y_sweep"), season_id),
        (destination, yield_amount),
    );
    Ok(yield_amount)
}

/// Recalls every deployed principal position and returns principal plus yield
/// to `destination`, closing the season sleeve.
pub fn close_yield_season(
    env: &Env,
    season_id: u64,
    destination: Address,
) -> Result<i128, YieldEscrowError> {
    let mut season = load_season(env, season_id)?;
    ensure_open(&season)?;

    if season.deployed_principal > 0 {
        let config = load_config(env).ok_or(YieldEscrowError::YieldAdapterDisabled)?;
        let vault = configured_vault(&config)?;
        let vault_client = YieldVaultClient::new(env, &vault);
        let returned = vault_client.withdraw(
            &season.asset,
            &season.deployed_principal,
            &env.current_contract_address(),
            &season_id,
        );
        if returned < season.deployed_principal {
            return Err(YieldEscrowError::VaultReturnShortfall);
        }
        season.realized_yield =
            checked_add(season.realized_yield, returned - season.deployed_principal)?;
        season.idle_principal = checked_add(season.idle_principal, season.deployed_principal)?;
        season.deployed_principal = 0;
    }

    let payout = checked_add(season.idle_principal, season.realized_yield)?;
    if payout > 0 {
        let token_client = token::Client::new(env, &season.asset);
        token_client.transfer(&env.current_contract_address(), &destination, &payout);
    }
    season.idle_principal = 0;
    season.realized_yield = 0;
    season.closed = true;
    save_season(env, season_id, &season);
    env.events()
        .publish((symbol_short!("y_close"), season_id), (destination, payout));
    Ok(payout)
}

pub fn get_yield_season(env: &Env, season_id: u64) -> Option<YieldSeasonState> {
    load_season(env, season_id).ok()
}

/// Returns idle principal plus realized yield plus the live vault position value.
pub fn get_yield_position_value(env: &Env, season_id: u64) -> Result<i128, YieldEscrowError> {
    let season = load_season(env, season_id)?;
    let mut value = checked_add(season.idle_principal, season.realized_yield)?;
    if season.deployed_principal > 0 {
        let config = load_config(env).ok_or(YieldEscrowError::YieldAdapterDisabled)?;
        let vault = configured_vault(&config)?;
        let vault_value =
            YieldVaultClient::new(env, &vault).total_assets(&season.asset, &season_id);
        value = checked_add(value, vault_value)?;
    }
    Ok(value)
}

#[cfg(test)]
mod test {
    use super::*;
    use crate::{FantasyXIEscrow, FantasyXIEscrowClient};
    use soroban_sdk::{contract, contractimpl, testutils::Address as _, Env};

    #[contract]
    struct MockYieldVault;

    #[contractimpl]
    impl MockYieldVault {
        pub fn deposit(_env: Env, _asset: Address, amount: i128, _season_id: u64) -> i128 {
            amount
        }

        pub fn withdraw(
            env: Env,
            asset: Address,
            amount: i128,
            recipient: Address,
            _season_id: u64,
        ) -> i128 {
            let payout = amount + 25;
            token::Client::new(&env, &asset).transfer(
                &env.current_contract_address(),
                &recipient,
                &payout,
            );
            payout
        }

        pub fn total_assets(env: Env, asset: Address, _season_id: u64) -> i128 {
            token::Client::new(&env, &asset).balance(&env.current_contract_address())
        }
    }

    fn setup() -> (
        Env,
        Address,
        Address,
        Address,
        FantasyXIEscrowClient<'static>,
    ) {
        let env = Env::default();
        env.mock_all_auths();
        let admin = Address::generate(&env);
        let token_admin = Address::generate(&env);
        let token = env
            .register_stellar_asset_contract_v2(token_admin)
            .address();
        let contract_id = env.register(FantasyXIEscrow, ());
        let client = FantasyXIEscrowClient::new(&env, &contract_id);
        client.initialize(&admin);
        (env, admin, token, contract_id, client)
    }

    #[test]
    fn test_yield_adapter_is_optional_and_disabled_by_default() {
        let (env, admin, token, _contract_id, client) = setup();
        let vault = env.register(MockYieldVault, ());
        let token_client = token::StellarAssetClient::new(&env, &token);
        token_client.mint(&admin, &1_000_000);

        assert!(client.get_yield_adapter_config().is_none());
        client.open_yield_season(&admin, &1, &token);
        client.fund_yield_season(&admin, &1, &1_000_000);
        assert_eq!(
            client.try_rebalance_yield_season(&admin, &1),
            Err(Ok(YieldEscrowError::YieldAdapterDisabled))
        );

        client.configure_yield_adapter(&admin, &Some(vault.clone()), &1_000, &true);
        let config = client.get_yield_adapter_config().unwrap();
        assert!(config.enabled);
        assert_eq!(config.reserve_bps, 1_000);

        assert_eq!(
            client.try_configure_yield_adapter(&admin, &Some(vault.clone()), &10_001, &true),
            Err(Ok(YieldEscrowError::InvalidReserveBps))
        );
        assert_eq!(
            client.try_configure_yield_adapter(&admin, &None, &1_000, &true),
            Err(Ok(YieldEscrowError::InvalidYieldVault))
        );
    }

    #[test]
    fn test_yield_adapter_routes_idle_principal_and_realizes_yield() {
        let (env, admin, token, _contract_id, client) = setup();
        let vault = env.register(MockYieldVault, ());
        let other_admin = Address::generate(&env);
        let treasury = Address::generate(&env);
        let token_admin_client = token::StellarAssetClient::new(&env, &token);
        let token_client = token::Client::new(&env, &token);
        token_admin_client.mint(&admin, &10_000_000);
        token_admin_client.mint(&vault, &25);

        client.configure_yield_adapter(&admin, &Some(vault.clone()), &1_000, &true);
        client.open_yield_season(&admin, &7, &token);
        assert_eq!(
            client.try_open_yield_season(&admin, &7, &token),
            Err(Ok(YieldEscrowError::YieldSeasonExists))
        );
        assert_eq!(
            client.try_configure_yield_adapter(&other_admin, &Some(vault.clone()), &1_000, &true),
            Err(Ok(YieldEscrowError::NotAuthorized))
        );

        client.fund_yield_season(&admin, &7, &1_000);
        assert_eq!(token_client.balance(&admin), 9_999_000);
        assert_eq!(client.rebalance_yield_season(&admin, &7), 900);
        assert_eq!(client.rebalance_yield_season(&admin, &7), 0);

        let season = client.get_yield_season(&7).unwrap();
        assert_eq!(season.idle_principal, 100);
        assert_eq!(season.deployed_principal, 900);
        assert_eq!(client.get_yield_position_value(&7), 1_025);
        assert_eq!(token_client.balance(&vault), 925);

        // Withdraw 200 principal plus the mock vault's 25 yield bonus.
        assert_eq!(client.recall_yield_season(&admin, &7, &200), 225);
        let after_recall = client.get_yield_season(&7).unwrap();
        assert_eq!(after_recall.idle_principal, 300);
        assert_eq!(after_recall.deployed_principal, 700);
        assert_eq!(after_recall.realized_yield, 25);

        assert_eq!(client.sweep_yield_season(&admin, &7, &treasury), 25);
        assert_eq!(token_client.balance(&treasury), 25);
        assert_eq!(client.sweep_yield_season(&admin, &7, &treasury), 0);

        // Closing recalls the remaining position and returns principal + yield.
        token_admin_client.mint(&vault, &25);
        let payout = client.close_yield_season(&admin, &7, &treasury);
        assert_eq!(payout, 1_025);
        assert_eq!(token_client.balance(&treasury), 1_050);
        assert_eq!(token_client.balance(&vault), 0);
        assert!(client.get_yield_season(&7).unwrap().closed);
        assert_eq!(
            client.try_fund_yield_season(&admin, &7, &100),
            Err(Ok(YieldEscrowError::YieldSeasonClosed))
        );
        assert_eq!(
            client.try_recall_yield_season(&admin, &7, &1),
            Err(Ok(YieldEscrowError::YieldSeasonClosed))
        );
        assert_eq!(
            client.try_rebalance_yield_season(&admin, &7),
            Err(Ok(YieldEscrowError::YieldSeasonClosed))
        );
    }
}
