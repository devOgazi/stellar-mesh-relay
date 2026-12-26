#![cfg(test)]
use super::*;
use soroban_sdk::{testutils::Address as _, Address, BytesN, Env, String};

#[test]
fn test_register_record_and_confirm_relay() {
    let env = Env::default();
    env.mock_all_auths();

    let contract_id = env.register(RelayerRegistryContract, ());
    let client = RelayerRegistryContractClient::new(&env, &contract_id);

    let relayer = Address::generate(&env);
    let sender = Address::generate(&env);
    client.register_relayer(
        &relayer,
        &String::from_str(&env, "+15550109999"),
        &500_000,
        &String::from_str(&env, "NG-LAGOS"),
    );

    let info = client.get_relayer(&relayer).unwrap();
    assert_eq!(info.min_tip_stroops, 500_000);
    assert_eq!(info.relays_completed, 0);
    assert_eq!(info.verified_relays, 0);
    assert!(info.active);

    let tx_hash = BytesN::from_array(&env, &[7u8; 32]);
    let count = client.record_relay(&relayer, &tx_hash);
    assert_eq!(count, 1);

    let verified = client.confirm_relay(&sender, &relayer, &tx_hash);
    assert_eq!(verified, 1);

    let all = client.list_relayers();
    assert_eq!(all.len(), 1);
    let entry = all.get(0).unwrap();
    assert_eq!(entry.relays_completed, 1);
    assert_eq!(entry.verified_relays, 1);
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

#[test]
#[should_panic(expected = "Relayer cannot self-confirm")]
fn test_rejects_self_confirm() {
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

    let tx_hash = BytesN::from_array(&env, &[3u8; 32]);
    client.confirm_relay(&relayer, &relayer, &tx_hash);
}

#[test]
fn test_pagination_and_active_filter() {
    let env = Env::default();
    env.mock_all_auths();

    let contract_id = env.register(RelayerRegistryContract, ());
    let client = RelayerRegistryContractClient::new(&env, &contract_id);

    let r1 = Address::generate(&env);
    let r2 = Address::generate(&env);
    let r3 = Address::generate(&env);

    client.register_relayer(
        &r1,
        &String::from_str(&env, "+1001"),
        &100,
        &String::from_str(&env, "R1"),
    );
    client.register_relayer(
        &r2,
        &String::from_str(&env, "+1002"),
        &200,
        &String::from_str(&env, "R2"),
    );
    client.register_relayer(
        &r3,
        &String::from_str(&env, "+1003"),
        &300,
        &String::from_str(&env, "R3"),
    );

    client.set_active(&r2, &false);

    assert_eq!(client.relayer_count(), 3);
    let page1 = client.list_relayers_page(&0, &2);
    assert_eq!(page1.len(), 2);
    let page2 = client.list_relayers_page(&2, &2);
    assert_eq!(page2.len(), 1);
    assert_eq!(page2.get(0).unwrap().address, r3);

    let active = client.list_active_relayers(&0, &10);
    assert_eq!(active.len(), 2);
    assert_eq!(active.get(0).unwrap().address, r1);
    assert_eq!(active.get(1).unwrap().address, r3);
}
