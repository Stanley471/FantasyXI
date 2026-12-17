#![no_std]

use soroban_sdk::{
    contract, contracterror, contractimpl, contracttype, symbol_short, Address, BytesN, Env,
    String, Vec,
};

const DAY_IN_LEDGERS: u32 = 17280;
const INSTANCE_BUMP_AMOUNT: u32 = 30 * DAY_IN_LEDGERS;
const INSTANCE_LIFETIME_THRESHOLD: u32 = 14 * DAY_IN_LEDGERS;
const PERSISTENT_BUMP_AMOUNT: u32 = 30 * DAY_IN_LEDGERS;
const PERSISTENT_LIFETIME_THRESHOLD: u32 = 14 * DAY_IN_LEDGERS;

/// Maximum accepted season label length, e.g. "2025/26".
pub const MAX_SEASON_LENGTH: u32 = 64;

#[contracterror]
#[derive(Copy, Clone, Debug, Eq, PartialEq, PartialOrd, Ord)]
#[repr(u32)]
pub enum ChampionTrophyError {
    AlreadyInitialized = 1,
    NotInitialized = 2,
    NotAuthorized = 3,
    InvalidMinter = 4,
    InvalidTokenId = 5,
    InvalidSeason = 6,
    InvalidMetadata = 7,
    TrophyAlreadyMinted = 8,
    LeagueSeasonAlreadyAwarded = 9,
    TrophyNotFound = 10,
    NonTransferable = 11,
}

/// Immutable record of a champion's soulbound trophy.
#[contracttype]
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ChampionTrophy {
    pub token_id: u64,
    pub league_id: u64,
    pub season: String,
    pub owner: Address,
    pub metadata_hash: BytesN<32>,
    pub minted_at: u64,
    pub minted_by: Address,
}

#[contracttype]
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum TrophyDataKey {
    Admin,
    Minter(Address),
    Trophy(u64),
    LeagueSeason(u64, String),
    OwnerTokens(Address),
    TotalSupply,
}

#[contract]
pub struct ChampionTrophySbt;

#[contractimpl]
impl ChampionTrophySbt {
    fn require_admin(env: &Env, admin: &Address) -> Result<(), ChampionTrophyError> {
        admin.require_auth();
        let stored: Address = env
            .storage()
            .instance()
            .get(&TrophyDataKey::Admin)
            .ok_or(ChampionTrophyError::NotInitialized)?;
        if &stored != admin {
            return Err(ChampionTrophyError::NotAuthorized);
        }
        Ok(())
    }

    fn is_authorized_minter(env: &Env, minter: &Address) -> Result<bool, ChampionTrophyError> {
        let admin: Address = env
            .storage()
            .instance()
            .get(&TrophyDataKey::Admin)
            .ok_or(ChampionTrophyError::NotInitialized)?;
        if &admin == minter {
            return Ok(true);
        }
        Ok(env
            .storage()
            .persistent()
            .get(&TrophyDataKey::Minter(minter.clone()))
            .unwrap_or(false))
    }

    fn extend_instance_ttl(env: &Env) {
        env.storage()
            .instance()
            .extend_ttl(INSTANCE_LIFETIME_THRESHOLD, INSTANCE_BUMP_AMOUNT);
    }

    fn extend_persistent_ttl(env: &Env, key: &TrophyDataKey) {
        env.storage().persistent().extend_ttl(
            key,
            PERSISTENT_LIFETIME_THRESHOLD,
            PERSISTENT_BUMP_AMOUNT,
        );
    }

    /// One-time initialization with the contract admin, who may also mint.
    pub fn initialize(env: Env, admin: Address) -> Result<(), ChampionTrophyError> {
        if env.storage().instance().has(&TrophyDataKey::Admin) {
            return Err(ChampionTrophyError::AlreadyInitialized);
        }
        admin.require_auth();
        env.storage().instance().set(&TrophyDataKey::Admin, &admin);
        env.storage()
            .instance()
            .set(&TrophyDataKey::TotalSupply, &0u64);
        Self::extend_instance_ttl(&env);
        env.events()
            .publish((symbol_short!("trophy"), symbol_short!("init")), admin);
        Ok(())
    }

    /// Transfers administrative control to another address.
    pub fn transfer_admin(
        env: Env,
        admin: Address,
        new_admin: Address,
    ) -> Result<(), ChampionTrophyError> {
        Self::require_admin(&env, &admin)?;
        env.storage()
            .instance()
            .set(&TrophyDataKey::Admin, &new_admin);
        Self::extend_instance_ttl(&env);
        env.events().publish(
            (symbol_short!("trophy"), symbol_short!("admin")),
            (admin, new_admin),
        );
        Ok(())
    }

    /// Grants a backend settlement worker permission to mint trophies.
    pub fn add_minter(
        env: Env,
        admin: Address,
        minter: Address,
    ) -> Result<(), ChampionTrophyError> {
        Self::require_admin(&env, &admin)?;
        let key = TrophyDataKey::Minter(minter.clone());
        env.storage().persistent().set(&key, &true);
        Self::extend_persistent_ttl(&env, &key);
        Self::extend_instance_ttl(&env);
        env.events()
            .publish((symbol_short!("trophy"), symbol_short!("minter")), minter);
        Ok(())
    }

    /// Revokes a previously authorized minter. The admin remains authorized.
    pub fn remove_minter(
        env: Env,
        admin: Address,
        minter: Address,
    ) -> Result<(), ChampionTrophyError> {
        Self::require_admin(&env, &admin)?;
        env.storage()
            .persistent()
            .remove(&TrophyDataKey::Minter(minter.clone()));
        Self::extend_instance_ttl(&env);
        env.events()
            .publish((symbol_short!("trophy"), symbol_short!("removed")), minter);
        Ok(())
    }

    /// Mints one soulbound champion trophy.
    ///
    /// A token id is unique forever, and a league can award only one champion
    /// trophy per season even if a caller supplies a different token id.
    pub fn mint(
        env: Env,
        minter: Address,
        recipient: Address,
        token_id: u64,
        league_id: u64,
        season: String,
        metadata_hash: BytesN<32>,
    ) -> Result<u64, ChampionTrophyError> {
        minter.require_auth();
        if !Self::is_authorized_minter(&env, &minter)? {
            return Err(ChampionTrophyError::InvalidMinter);
        }
        if token_id == 0 {
            return Err(ChampionTrophyError::InvalidTokenId);
        }
        if season.is_empty() || season.len() > MAX_SEASON_LENGTH {
            return Err(ChampionTrophyError::InvalidSeason);
        }
        if metadata_hash.to_array().iter().all(|byte| *byte == 0) {
            return Err(ChampionTrophyError::InvalidMetadata);
        }

        let trophy_key = TrophyDataKey::Trophy(token_id);
        if env.storage().persistent().has(&trophy_key) {
            return Err(ChampionTrophyError::TrophyAlreadyMinted);
        }

        let season_key = TrophyDataKey::LeagueSeason(league_id, season.clone());
        if env.storage().persistent().has(&season_key) {
            return Err(ChampionTrophyError::LeagueSeasonAlreadyAwarded);
        }

        let minted_at = env.ledger().timestamp();
        let trophy = ChampionTrophy {
            token_id,
            league_id,
            season,
            owner: recipient.clone(),
            metadata_hash,
            minted_at,
            minted_by: minter,
        };

        env.storage().persistent().set(&trophy_key, &trophy);
        Self::extend_persistent_ttl(&env, &trophy_key);

        env.storage().persistent().set(&season_key, &token_id);
        Self::extend_persistent_ttl(&env, &season_key);

        let owner_key = TrophyDataKey::OwnerTokens(recipient.clone());
        let mut owner_tokens: Vec<u64> = env
            .storage()
            .persistent()
            .get(&owner_key)
            .unwrap_or_else(|| Vec::new(&env));
        owner_tokens.push_back(token_id);
        env.storage().persistent().set(&owner_key, &owner_tokens);
        Self::extend_persistent_ttl(&env, &owner_key);

        let total_supply: u64 = env
            .storage()
            .instance()
            .get(&TrophyDataKey::TotalSupply)
            .unwrap_or(0);
        env.storage()
            .instance()
            .set(&TrophyDataKey::TotalSupply, &(total_supply + 1));
        Self::extend_instance_ttl(&env);

        env.events().publish(
            (symbol_short!("trophy"), symbol_short!("minted"), token_id),
            (recipient, league_id, trophy.season.clone()),
        );

        Ok(token_id)
    }

    /// Soulbound tokens can never be transferred between accounts.
    pub fn transfer(
        _env: Env,
        _from: Address,
        _to: Address,
        _token_id: u64,
    ) -> Result<(), ChampionTrophyError> {
        Err(ChampionTrophyError::NonTransferable)
    }

    /// Soulbound tokens cannot be transferred on behalf of an owner.
    pub fn transfer_from(
        _env: Env,
        _spender: Address,
        _from: Address,
        _to: Address,
        _token_id: u64,
    ) -> Result<(), ChampionTrophyError> {
        Err(ChampionTrophyError::NonTransferable)
    }

    /// Soulbound tokens cannot be approved for transfer.
    pub fn approve(
        _env: Env,
        _from: Address,
        _spender: Address,
        _token_id: u64,
        _live_until_ledger: u32,
    ) -> Result<(), ChampionTrophyError> {
        Err(ChampionTrophyError::NonTransferable)
    }

    /// Soulbound tokens cannot grant blanket transfer approval.
    pub fn set_approval_for_all(
        _env: Env,
        _owner: Address,
        _operator: Address,
        _approved: bool,
    ) -> Result<(), ChampionTrophyError> {
        Err(ChampionTrophyError::NonTransferable)
    }

    pub fn get_admin(env: Env) -> Result<Address, ChampionTrophyError> {
        env.storage()
            .instance()
            .get(&TrophyDataKey::Admin)
            .ok_or(ChampionTrophyError::NotInitialized)
    }

    pub fn is_minter(env: Env, minter: Address) -> bool {
        Self::is_authorized_minter(&env, &minter).unwrap_or(false)
    }

    pub fn total_supply(env: Env) -> u64 {
        env.storage()
            .instance()
            .get(&TrophyDataKey::TotalSupply)
            .unwrap_or(0)
    }

    pub fn get_trophy(env: Env, token_id: u64) -> Result<ChampionTrophy, ChampionTrophyError> {
        env.storage()
            .persistent()
            .get(&TrophyDataKey::Trophy(token_id))
            .ok_or(ChampionTrophyError::TrophyNotFound)
    }

    pub fn owner_of(env: Env, token_id: u64) -> Result<Address, ChampionTrophyError> {
        Ok(Self::get_trophy(env, token_id)?.owner)
    }

    pub fn balance_of(env: Env, owner: Address) -> u32 {
        env.storage()
            .persistent()
            .get::<_, Vec<u64>>(&TrophyDataKey::OwnerTokens(owner))
            .map(|tokens| tokens.len())
            .unwrap_or(0)
    }

    pub fn tokens_of(env: Env, owner: Address) -> Vec<u64> {
        env.storage()
            .persistent()
            .get(&TrophyDataKey::OwnerTokens(owner))
            .unwrap_or_else(|| Vec::new(&env))
    }

    pub fn trophy_id_for(
        env: Env,
        league_id: u64,
        season: String,
    ) -> Result<u64, ChampionTrophyError> {
        env.storage()
            .persistent()
            .get(&TrophyDataKey::LeagueSeason(league_id, season))
            .ok_or(ChampionTrophyError::TrophyNotFound)
    }

    pub fn has_trophy(env: Env, league_id: u64, season: String) -> bool {
        env.storage()
            .persistent()
            .has(&TrophyDataKey::LeagueSeason(league_id, season))
    }
}
