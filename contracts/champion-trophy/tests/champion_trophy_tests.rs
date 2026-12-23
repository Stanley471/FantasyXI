use fantasyxi_champion_trophy::{ChampionTrophyError, ChampionTrophySbt, ChampionTrophySbtClient};
use soroban_sdk::testutils::{Address as _, Ledger};
use soroban_sdk::{Address, BytesN, Env, String};

fn setup<'a>() -> (
    Env,
    Address,
    Address,
    ChampionTrophySbtClient<'a>,
    BytesN<32>,
) {
    let env = Env::default();
    env.mock_all_auths();
    env.ledger().set_timestamp(1_700_000_000);

    let admin = Address::generate(&env);
    let minter = Address::generate(&env);
    let contract_id = env.register(ChampionTrophySbt, ());
    let client = ChampionTrophySbtClient::new(&env, &contract_id);
    client.initialize(&admin);

    let metadata_hash = BytesN::from_array(&env, &[0xab; 32]);
    (env, admin, minter, client, metadata_hash)
}

#[test]
fn initializes_once_and_authorizes_admin_and_minters() {
    let (env, admin, minter, client, _) = setup();
    let season = String::from_str(&env, "2025/26");

    assert_eq!(client.get_admin(), admin);
    assert!(client.is_minter(&admin));
    assert!(!client.is_minter(&minter));

    assert_eq!(
        client.try_initialize(&admin),
        Err(Ok(ChampionTrophyError::AlreadyInitialized))
    );

    client.add_minter(&admin, &minter);
    assert!(client.is_minter(&minter));

    client.remove_minter(&admin, &minter);
    assert!(!client.is_minter(&minter));
    assert_eq!(
        client.try_remove_minter(&minter, &admin),
        Err(Ok(ChampionTrophyError::NotAuthorized))
    );

    // Admin remains a valid minter even after removing another minter.
    let recipient = Address::generate(&env);
    client.add_minter(&admin, &minter);
    let token_id = client.mint(
        &admin,
        &recipient,
        &11,
        &42,
        &season,
        &BytesN::from_array(&env, &[0x11; 32]),
    );
    assert_eq!(token_id, 11);
}

#[test]
fn mints_soulbound_trophy_with_metadata_and_owner_index() {
    let (env, admin, minter, client, metadata_hash) = setup();
    let recipient = Address::generate(&env);
    let season = String::from_str(&env, "2025/26");

    client.add_minter(&admin, &minter);
    let token_id = client.mint(&minter, &recipient, &7, &99, &season, &metadata_hash);

    assert_eq!(token_id, 7);
    assert_eq!(client.total_supply(), 1);
    assert_eq!(client.balance_of(&recipient), 1);
    assert_eq!(client.owner_of(&7), recipient);
    assert_eq!(client.tokens_of(&recipient).get(0), Some(7));
    assert_eq!(client.trophy_id_for(&99, &season), 7);
    assert!(client.has_trophy(&99, &season));

    let trophy = client.get_trophy(&7);
    assert_eq!(trophy.league_id, 99);
    assert_eq!(trophy.season, season);
    assert_eq!(trophy.owner, recipient);
    assert_eq!(trophy.metadata_hash, metadata_hash);
    assert_eq!(trophy.minted_at, 1_700_000_000);
    assert_eq!(trophy.minted_by, minter);

    assert_eq!(
        client.try_get_trophy(&8),
        Err(Ok(ChampionTrophyError::TrophyNotFound))
    );
}

#[test]
fn rejects_unauthorized_and_duplicate_mints() {
    let (env, _admin, minter, client, metadata_hash) = setup();
    let recipient = Address::generate(&env);
    let season = String::from_str(&env, "2025/26");

    assert_eq!(
        client.try_mint(&minter, &recipient, &1, &99, &season, &metadata_hash),
        Err(Ok(ChampionTrophyError::InvalidMinter))
    );

    client.mint(
        &client.get_admin(),
        &recipient,
        &1,
        &99,
        &season,
        &metadata_hash,
    );

    assert_eq!(
        client.try_mint(
            &client.get_admin(),
            &recipient,
            &1,
            &100,
            &String::from_str(&env, "2026/27"),
            &metadata_hash,
        ),
        Err(Ok(ChampionTrophyError::TrophyAlreadyMinted))
    );

    assert_eq!(
        client.try_mint(
            &client.get_admin(),
            &recipient,
            &2,
            &99,
            &season,
            &metadata_hash,
        ),
        Err(Ok(ChampionTrophyError::LeagueSeasonAlreadyAwarded))
    );
}

#[test]
fn validates_inputs_and_enforces_soulbound_semantics() {
    let (env, admin, _minter, client, metadata_hash) = setup();
    let recipient = Address::generate(&env);
    let other = Address::generate(&env);
    let season = String::from_str(&env, "2025/26");

    assert_eq!(
        client.try_mint(&admin, &recipient, &0, &1, &season, &metadata_hash),
        Err(Ok(ChampionTrophyError::InvalidTokenId))
    );
    assert_eq!(
        client.try_mint(
            &admin,
            &recipient,
            &1,
            &1,
            &String::from_str(&env, ""),
            &metadata_hash,
        ),
        Err(Ok(ChampionTrophyError::InvalidSeason))
    );
    assert_eq!(
        client.try_mint(
            &admin,
            &recipient,
            &1,
            &1,
            &season,
            &BytesN::from_array(&env, &[0; 32]),
        ),
        Err(Ok(ChampionTrophyError::InvalidMetadata))
    );

    client.mint(&admin, &recipient, &1, &1, &season, &metadata_hash);

    assert_eq!(
        client.try_transfer(&recipient, &other, &1),
        Err(Ok(ChampionTrophyError::NonTransferable))
    );
    assert_eq!(
        client.try_transfer_from(&recipient, &recipient, &other, &1),
        Err(Ok(ChampionTrophyError::NonTransferable))
    );
    assert_eq!(
        client.try_approve(&recipient, &other, &1, &100),
        Err(Ok(ChampionTrophyError::NonTransferable))
    );
    assert_eq!(
        client.try_set_approval_for_all(&recipient, &other, &true),
        Err(Ok(ChampionTrophyError::NonTransferable))
    );

    assert_eq!(client.owner_of(&1), recipient);
    assert_eq!(client.balance_of(&other), 0);
}
