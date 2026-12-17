//! Deterministic Soroban gas and footprint profiler for representative escrow flows.
//!
//! The test measures host-metered resources and estimated fees for league creation,
//! deposits, settlement, prize claims, and refunds. It writes a machine-readable
//! report for CI artifacts and fails if a flow regresses past generous Soroban
//! network limits.

use fantasyxi_escrow::{FantasyXIEscrow, FantasyXIEscrowClient, WinnerPayout};
use soroban_sdk::testutils::{Address as _, EnvTestConfig};
use soroban_sdk::{token, Address, Env};
use std::fmt::Write as _;
use std::fs;
use std::path::PathBuf;

const LEAGUE_ID: u64 = 77;
const ENTRY_FEE: i128 = 25_000_000;
const PLATFORM_FEE: i128 = 2_500_000;
const FIRST_PRIZE: i128 = 33_250_000;
const SECOND_PRIZE: i128 = 14_250_000;

const MAX_INSTRUCTIONS: i64 = 100_000_000;
const MAX_MEMORY_BYTES: i64 = 64 * 1024 * 1024;
const MAX_READ_ENTRIES: u32 = 64;
const MAX_WRITE_ENTRIES: u32 = 64;
const MAX_READ_BYTES: u32 = 256 * 1024;
const MAX_WRITE_BYTES: u32 = 128 * 1024;
const MAX_EVENT_BYTES: u32 = 16 * 1024;
const MAX_FEE_STROOPS: i64 = 10_000_000;

struct ResourceProfile {
    instructions: i64,
    mem_bytes: i64,
    read_entries: u32,
    write_entries: u32,
    read_bytes: u32,
    write_bytes: u32,
    contract_events_size_bytes: u32,
    persistent_rent_ledger_bytes: i64,
    persistent_entry_rent_bumps: u32,
    temporary_rent_ledger_bytes: i64,
    temporary_entry_rent_bumps: u32,
}

struct FeeProfile {
    total: i64,
    instructions: i64,
    read_entries: i64,
    write_entries: i64,
    read_bytes: i64,
    write_bytes: i64,
    contract_events: i64,
    persistent_entry_rent: i64,
    temporary_entry_rent: i64,
}

struct ScenarioProfile {
    name: &'static str,
    resources: ResourceProfile,
    fee: FeeProfile,
}

fn fixture() -> (Env, Address, Address, FantasyXIEscrowClient<'static>) {
    let mut env = Env::default();
    env.set_config(EnvTestConfig {
        capture_snapshot_at_drop: false,
    });
    env.mock_all_auths();

    let admin = Address::generate(&env);
    let token_admin = Address::generate(&env);
    let token_address = env
        .register_stellar_asset_contract_v2(token_admin)
        .address();
    let contract_id = env.register(FantasyXIEscrow, ());
    let client = FantasyXIEscrowClient::new(&env, &contract_id);
    client.initialize(&admin);

    (env, admin, token_address, client)
}

fn create_league_with_deposit(
    env: &Env,
    admin: &Address,
    token_address: &Address,
    client: &FantasyXIEscrowClient<'_>,
) -> Address {
    client.create_league(admin, &LEAGUE_ID, &ENTRY_FEE, token_address);

    let participant = Address::generate(env);
    let token_admin = token::StellarAssetClient::new(env, token_address);
    token_admin.mint(&participant, &ENTRY_FEE);
    client.deposit(&participant, &LEAGUE_ID);
    participant
}

fn create_settled_league(
    env: &Env,
    admin: &Address,
    token_address: &Address,
    client: &FantasyXIEscrowClient<'_>,
) -> Address {
    client.create_league(admin, &LEAGUE_ID, &ENTRY_FEE, token_address);

    let token_admin = token::StellarAssetClient::new(env, token_address);
    let first = Address::generate(env);
    let second = Address::generate(env);
    token_admin.mint(&first, &ENTRY_FEE);
    token_admin.mint(&second, &ENTRY_FEE);
    client.deposit(&first, &LEAGUE_ID);
    client.deposit(&second, &LEAGUE_ID);

    let mut winners = soroban_sdk::Vec::new(env);
    winners.push_back(WinnerPayout {
        winner: first.clone(),
        amount: FIRST_PRIZE,
    });
    winners.push_back(WinnerPayout {
        winner: second,
        amount: SECOND_PRIZE,
    });

    let treasury = Address::generate(env);
    client.settle(admin, &LEAGUE_ID, &winners, &treasury, &PLATFORM_FEE);
    first
}

fn capture(env: &Env, name: &'static str) -> ScenarioProfile {
    let estimate = env.cost_estimate();
    let resources = estimate.resources();
    let fee = estimate.fee();

    let profile = ScenarioProfile {
        name,
        resources: ResourceProfile {
            instructions: resources.instructions,
            mem_bytes: resources.mem_bytes,
            read_entries: resources.read_entries,
            write_entries: resources.write_entries,
            read_bytes: resources.read_bytes,
            write_bytes: resources.write_bytes,
            contract_events_size_bytes: resources.contract_events_size_bytes,
            persistent_rent_ledger_bytes: resources.persistent_rent_ledger_bytes,
            persistent_entry_rent_bumps: resources.persistent_entry_rent_bumps,
            temporary_rent_ledger_bytes: resources.temporary_rent_ledger_bytes,
            temporary_entry_rent_bumps: resources.temporary_entry_rent_bumps,
        },
        fee: FeeProfile {
            total: fee.total,
            instructions: fee.instructions,
            read_entries: fee.read_entries,
            write_entries: fee.write_entries,
            read_bytes: fee.read_bytes,
            write_bytes: fee.write_bytes,
            contract_events: fee.contract_events,
            persistent_entry_rent: fee.persistent_entry_rent,
            temporary_entry_rent: fee.temporary_entry_rent,
        },
    };

    assert_profile_within_limits(&profile);
    profile
}

fn assert_profile_within_limits(profile: &ScenarioProfile) {
    assert!(
        profile.resources.instructions > 0,
        "{} did not meter CPU instructions",
        profile.name
    );
    assert!(
        profile.resources.instructions <= MAX_INSTRUCTIONS,
        "{} exceeded CPU instruction limit: {} > {}",
        profile.name,
        profile.resources.instructions,
        MAX_INSTRUCTIONS
    );
    assert!(
        profile.resources.mem_bytes <= MAX_MEMORY_BYTES,
        "{} exceeded memory limit: {} > {}",
        profile.name,
        profile.resources.mem_bytes,
        MAX_MEMORY_BYTES
    );
    assert!(
        profile.resources.read_entries <= MAX_READ_ENTRIES,
        "{} exceeded read entry limit: {} > {}",
        profile.name,
        profile.resources.read_entries,
        MAX_READ_ENTRIES
    );
    assert!(
        profile.resources.write_entries <= MAX_WRITE_ENTRIES,
        "{} exceeded write entry limit: {} > {}",
        profile.name,
        profile.resources.write_entries,
        MAX_WRITE_ENTRIES
    );
    assert!(
        profile.resources.read_bytes <= MAX_READ_BYTES,
        "{} exceeded read byte limit: {} > {}",
        profile.name,
        profile.resources.read_bytes,
        MAX_READ_BYTES
    );
    assert!(
        profile.resources.write_bytes <= MAX_WRITE_BYTES,
        "{} exceeded write byte limit: {} > {}",
        profile.name,
        profile.resources.write_bytes,
        MAX_WRITE_BYTES
    );
    assert!(
        profile.resources.contract_events_size_bytes <= MAX_EVENT_BYTES,
        "{} exceeded contract event size limit: {} > {}",
        profile.name,
        profile.resources.contract_events_size_bytes,
        MAX_EVENT_BYTES
    );
    assert!(
        (0..=MAX_FEE_STROOPS).contains(&profile.fee.total),
        "{} exceeded estimated fee limit: {} > {}",
        profile.name,
        profile.fee.total,
        MAX_FEE_STROOPS
    );
}

fn profile_create_league() -> ScenarioProfile {
    let (env, admin, token_address, client) = fixture();
    client.create_league(&admin, &LEAGUE_ID, &ENTRY_FEE, &token_address);
    capture(&env, "create_league")
}

fn profile_deposit() -> ScenarioProfile {
    let (env, admin, token_address, client) = fixture();
    create_league_with_deposit(&env, &admin, &token_address, &client);
    capture(&env, "deposit")
}

fn profile_settle() -> ScenarioProfile {
    let (env, admin, token_address, client) = fixture();
    create_settled_league(&env, &admin, &token_address, &client);
    capture(&env, "settle")
}

fn profile_claim_prize() -> ScenarioProfile {
    let (env, admin, token_address, client) = fixture();
    let winner = create_settled_league(&env, &admin, &token_address, &client);
    client.claim_prize(&winner, &LEAGUE_ID);
    capture(&env, "claim_prize")
}

fn profile_refund() -> ScenarioProfile {
    let (env, admin, token_address, client) = fixture();
    let participant = create_league_with_deposit(&env, &admin, &token_address, &client);
    let mut participants = soroban_sdk::Vec::new(&env);
    participants.push_back(participant);
    client.refund(&admin, &LEAGUE_ID, &participants);
    capture(&env, "refund")
}

fn render_report(profiles: &[ScenarioProfile]) -> String {
    let mut output = String::new();
    writeln!(output, "{{").expect("write report header");
    writeln!(output, "  \"schema_version\": 1,").expect("write report schema");
    writeln!(output, "  \"limits\": {{").expect("write limits header");
    writeln!(output, "    \"max_instructions\": {MAX_INSTRUCTIONS},").expect("write limit");
    writeln!(output, "    \"max_memory_bytes\": {MAX_MEMORY_BYTES},").expect("write limit");
    writeln!(output, "    \"max_read_entries\": {MAX_READ_ENTRIES},").expect("write limit");
    writeln!(output, "    \"max_write_entries\": {MAX_WRITE_ENTRIES},").expect("write limit");
    writeln!(output, "    \"max_read_bytes\": {MAX_READ_BYTES},").expect("write limit");
    writeln!(output, "    \"max_write_bytes\": {MAX_WRITE_BYTES},").expect("write limit");
    writeln!(output, "    \"max_event_bytes\": {MAX_EVENT_BYTES},").expect("write limit");
    writeln!(output, "    \"max_fee_stroops\": {MAX_FEE_STROOPS}").expect("write limit");
    writeln!(output, "  }},").expect("close limits");
    writeln!(output, "  \"scenarios\": [").expect("write scenarios header");

    for (index, profile) in profiles.iter().enumerate() {
        writeln!(output, "    {{").expect("write scenario header");
        writeln!(output, "      \"scenario\": \"{}\",", profile.name).expect("write name");
        writeln!(output, "      \"resources\": {{").expect("write resources header");
        writeln!(
            output,
            "        \"instructions\": {},",
            profile.resources.instructions
        )
        .expect("write resource");
        writeln!(
            output,
            "        \"mem_bytes\": {},",
            profile.resources.mem_bytes
        )
        .expect("write resource");
        writeln!(
            output,
            "        \"read_entries\": {},",
            profile.resources.read_entries
        )
        .expect("write resource");
        writeln!(
            output,
            "        \"write_entries\": {},",
            profile.resources.write_entries
        )
        .expect("write resource");
        writeln!(
            output,
            "        \"read_bytes\": {},",
            profile.resources.read_bytes
        )
        .expect("write resource");
        writeln!(
            output,
            "        \"write_bytes\": {},",
            profile.resources.write_bytes
        )
        .expect("write resource");
        writeln!(
            output,
            "        \"contract_events_size_bytes\": {},",
            profile.resources.contract_events_size_bytes
        )
        .expect("write resource");
        writeln!(
            output,
            "        \"persistent_rent_ledger_bytes\": {},",
            profile.resources.persistent_rent_ledger_bytes
        )
        .expect("write resource");
        writeln!(
            output,
            "        \"persistent_entry_rent_bumps\": {},",
            profile.resources.persistent_entry_rent_bumps
        )
        .expect("write resource");
        writeln!(
            output,
            "        \"temporary_rent_ledger_bytes\": {},",
            profile.resources.temporary_rent_ledger_bytes
        )
        .expect("write resource");
        writeln!(
            output,
            "        \"temporary_entry_rent_bumps\": {}",
            profile.resources.temporary_entry_rent_bumps
        )
        .expect("write resource");
        writeln!(output, "      }},").expect("close resources");
        writeln!(output, "      \"fee\": {{").expect("write fee header");
        writeln!(output, "        \"total\": {},", profile.fee.total).expect("write fee");
        writeln!(
            output,
            "        \"instructions\": {},",
            profile.fee.instructions
        )
        .expect("write fee");
        writeln!(
            output,
            "        \"read_entries\": {},",
            profile.fee.read_entries
        )
        .expect("write fee");
        writeln!(
            output,
            "        \"write_entries\": {},",
            profile.fee.write_entries
        )
        .expect("write fee");
        writeln!(
            output,
            "        \"read_bytes\": {},",
            profile.fee.read_bytes
        )
        .expect("write fee");
        writeln!(
            output,
            "        \"write_bytes\": {},",
            profile.fee.write_bytes
        )
        .expect("write fee");
        writeln!(
            output,
            "        \"contract_events\": {},",
            profile.fee.contract_events
        )
        .expect("write fee");
        writeln!(
            output,
            "        \"persistent_entry_rent\": {},",
            profile.fee.persistent_entry_rent
        )
        .expect("write fee");
        writeln!(
            output,
            "        \"temporary_entry_rent\": {}",
            profile.fee.temporary_entry_rent
        )
        .expect("write fee");
        writeln!(output, "      }}").expect("close fee");
        if index + 1 == profiles.len() {
            writeln!(output, "    }}").expect("close scenario");
        } else {
            writeln!(output, "    }},").expect("close scenario");
        }
    }

    writeln!(output, "  ]").expect("close scenarios");
    writeln!(output, "}}").expect("close report");
    output
}

fn report_path() -> PathBuf {
    let configured = std::env::var("SOROBAN_GAS_PROFILE_OUTPUT").unwrap_or_default();
    if !configured.trim().is_empty() {
        return PathBuf::from(configured);
    }

    PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .join("target")
        .join("soroban-gas-footprint-report.json")
}

fn write_report(report: &str) -> PathBuf {
    let path = report_path();
    if let Some(parent) = path
        .parent()
        .filter(|parent| !parent.as_os_str().is_empty())
    {
        fs::create_dir_all(parent).expect("create gas profile report directory");
    }
    fs::write(&path, report).expect("write gas profile report");
    path
}

#[test]
fn profiles_representative_soroban_escrow_flows() {
    let profiles = [
        profile_create_league(),
        profile_deposit(),
        profile_settle(),
        profile_claim_prize(),
        profile_refund(),
    ];

    assert_eq!(profiles.len(), 5);
    let report = render_report(&profiles);
    let path = write_report(&report);
    println!(
        "Soroban gas and footprint report written to {}",
        path.display()
    );
    println!("{report}");
}
