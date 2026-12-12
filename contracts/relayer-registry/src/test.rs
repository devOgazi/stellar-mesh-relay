#![cfg(test)]
use super::*;
use soroban_sdk::{testutils::Address as _, Address, BytesN, Env, String};

#[test]
fn test_register_and_record_relay() {
    let env = Env::default();
    env.mock_all_auths();

    let contract_id = env.register(RelayerRegistryContract, ());
    let client = RelayerRegistryContractClient::new(&env, &contract_id);

    let relayer = Address::generate(&env);
    client.register_relayer(
        &relayer,
        &String::from_str(&env, "+15550109999"),
        &500_000,
        &String::from_str(&env, "NG-LAGOS"),
    );

    let info = client.get_relayer(&relayer).unwrap();
    assert_eq!(info.min_tip_stroops, 500_000);
    assert_eq!(info.relays_completed, 0);
    assert!(info.active);

    let tx_hash = BytesN::from_array(&env, &[7u8; 32]);
    let count = client.record_relay(&relayer, &tx_hash);
    assert_eq!(count, 1);

    let all = client.list_relayers();
    assert_eq!(all.len(), 1);
    assert_eq!(all.get(0).unwrap().relays_completed, 1);
}

#[test]
#[should_panic(expected = "Relay already recorded for this tx_hash")]
fn test_rejects_duplicate_relay_record() {
    let env = Env::default();
    env.mock_all_auths();

    let contract_id = env.register(RelayerRegistryContract, ());
    let client = RelayerRegistryContractClient::new(&env, &contract_id);

    let relayer = Address::generate(&env);
    client.register_relayer(
        &relayer,
        &String::from_str(&env, "+15550109999"),
        &100_000,
        &String::from_str(&env, "KE-NAIROBI"),
    );

    let tx_hash = BytesN::from_array(&env, &[9u8; 32]);
    client.record_relay(&relayer, &tx_hash);
    client.record_relay(&relayer, &tx_hash);
}
