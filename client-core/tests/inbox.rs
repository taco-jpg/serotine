//! Regression fixtures exercise projection of pre-verified records. Signatures
//! and transport checks run separately in the compiled-client suites.
use serde_json::{Value as V, json};
use serotine_client_compat::model::reduce;

const GROUP: &str = "group:12345678-0000-4000-8000-000000000123";

fn user(digit: &str) -> String {
    format!("04{}", digit.repeat(128))
}

fn row(kind: &str, id: &str, time: i64, outgoing: bool, payload: V) -> V {
    let (author, to) = if outgoing {
        (user("a"), user("b"))
    } else {
        (user("b"), user("a"))
    };
    json!({"key":id,"local":outgoing,"receivedAt":time,"event":{"author":author,"recipients":[to],
        "conversationId":to,"id":id,"timestamp":time,"kind":kind,"payload":payload}})
}

fn project(events: V, prefs: V) -> V {
    reduce(
        &json!({"owner":user("a"),"records":events,"preferences":prefs}),
        100,
        false,
    )
    .unwrap()
}

#[test]
fn private_cutoff_and_expiry_redact_all_replies() {
    let events = json!([
        row(
            "private-message",
            "secret",
            10,
            false,
            json!({"expiresAt":110,"secret":true})
        ),
        row(
            "private-message",
            "expired",
            20,
            true,
            json!({"expiresAt":100})
        ),
        row("message", "reply", 21, true, json!({"replyTo":"secret"})),
        row(
            "private-destroy",
            "cutoff",
            22,
            false,
            json!({"destroyBefore":10})
        ),
        row(
            "private-message",
            "current",
            23,
            false,
            json!({"expiresAt":101,"secret":true})
        ),
        row(
            "pin",
            "pin",
            24,
            false,
            json!({"targetId":"current","pinned":true})
        )
    ]);
    let v = project(events, json!({}));
    assert_eq!(v["messages"].as_array().unwrap().len(), 2);
    assert!(v["messages"][0].get("replyTo").is_none());
    assert_eq!(v["messages"][1]["pinned"], false);
    assert_eq!(v["conversations"][0]["preview"], "Access key");
    assert_eq!(v["conversations"][0]["unreadCount"], 1);
}
#[test]
fn controls_before_targets_retain_authority_and_source_indices() {
    let v = project(
        json!([
            row(
                "receipt",
                "r",
                3,
                false,
                json!({"targetId":"text","receipt":"read"})
            ),
            row("edit", "legit", 4, true, json!({"targetId":"text"})),
            row("edit", "forged", 5, false, json!({"targetId":"text"})),
            row("message", "text", 6, true, json!({})),
            row("vote", "v", 7, false, json!({"option":1,"targetId":"poll"})),
            row(
                "vote",
                "bad",
                8,
                false,
                json!({"option":2,"targetId":"poll"})
            ),
            row("poll", "poll", 9, true, json!({"optionCount":2}))
        ]),
        json!({}),
    );
    let first = &v["messages"][0];
    assert_eq!(first["edit"], 1);
    assert_eq!(first["source"], 3);
    assert_eq!(first["delivery"], "read");
    assert_eq!(first["readBy"], json!([user("b")]));
    assert_eq!(v["messages"][1]["votes"][user("b")], 1);
}

fn group_event(kind: &str, key: &str, t: i64, epoch: i64, admin: &str) -> V {
    let mut r = row(kind, key, t, false, json!({}));
    r["event"]["conversationId"] = json!(GROUP);
    r["event"]["group"] = json!({"id":GROUP,"epoch":epoch,"admin":user(admin),"name":"Group","members":[user("a"),user("b")],"updatedAt":epoch});
    r
}
#[test]
fn consent_and_epoch_prevent_replacement_or_replay() {
    let rows = json!([
        group_event("group", "initial", 1, 1, "b"),
        group_event("message", "first", 2, 1, "b"),
        group_event("group", "replaced", 3, 2, "c"),
        group_event("group", "bump", 4, 3, "b"),
        group_event("message", "stale", 5, 1, "b"),
        group_event("message", "second", 6, 3, "b")
    ]);
    let pending = project(rows.clone(), json!({}));
    assert_eq!(pending["messages"], json!([]));
    assert_eq!(pending["conversations"][0]["request"], true);
    let accepted = project(rows, json!({"accepted":[GROUP]}));
    assert_eq!(
        accepted["authorized"],
        json!(["initial", "first", "bump", "second"])
    );
    assert_eq!(accepted["groups"][0]["epoch"], 3);
}
#[test]
fn blocked_deleted_and_closed_conversations() {
    let rows = json!([
        row("message", "foo", 1, false, json!({})),
        row("message", "bar", 2, false, json!({}))
    ]);
    assert_eq!(
        project(rows.clone(), json!({"blocked":[user("b")]}))["messages"],
        json!([])
    );
    let v = project(rows, json!({"deleted":{(user("b")):{"deletedAt":1}}}));
    assert_eq!(v["messages"].as_array().unwrap().len(), 1);
    assert_eq!(v["messages"][0]["id"], "bar");
    let mut group = group_event("group", "close", 4, 4, "b");
    group["event"]["group"]["deleted"] = json!(true);
    let v = project(json!([group]), json!({}));
    let g = v["conversations"]
        .as_array()
        .unwrap()
        .iter()
        .find(|c| c["id"] == GROUP)
        .unwrap();
    assert_eq!(g["members"], json!([]));
    assert_eq!(g["request"], false);
}

#[test]
fn interned_group_snapshot_zero_is_not_an_absent_group() {
    let mut g = group_event("message", "group-message", 1, 1, "b");
    let snapshot = g["event"]["group"].take();
    g["event"]["group"] = json!(0);
    let mut input = json!({"owner":user("a"),"records":[g],"snapshots":[snapshot],"preferences":{"accepted":[GROUP]}});
    let model = reduce(&input, 100, false).unwrap();
    assert_eq!(model["groups"][0]["id"], GROUP);
    assert_eq!(model["messages"][0]["conversationId"], GROUP);
    input["records"][0]["event"]["group"] = json!(1);
    assert!(reduce(&input, 100, false).is_err());
}
