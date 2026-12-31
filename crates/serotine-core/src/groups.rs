//! Explicit signed group invitations and terminal administrator authority.
use crate::{
    Context, Error, Result, auth,
    protocol::{self, AUTH_WINDOW_MS, RequestProof, js_json, n, s},
    retention,
    storage::{execute, first, rows},
};
use serde_json::{Value, json};

pub async fn status(ctx: &Context<'_>, group_id: &str, admin: &str, viewer: &str) -> Result<Value> {
    let group = first(
        ctx.db,
        "SELECT terminalAt FROM GroupAuthority WHERE groupId = ? AND admin = ?",
        vec![json!(group_id), json!(admin)],
    )
    .await?
    .ok_or_else(|| {
        Error::new(
            404,
            "This group has not been registered. Ask its administrator to resend the invitation.",
        )
    })?;
    let mut params = vec![json!(group_id), json!(admin)];
    if viewer != admin {
        params.push(json!(viewer));
    }
    let mut invitations=rows(ctx.db,&format!("SELECT invitationId, invitee, expiresAt, status, acceptance FROM GroupInvitationStatus WHERE groupId = ? AND admin = ?{}",if viewer==admin{""}else{" AND invitee = ?"}),params).await?;
    for row in &mut invitations {
        let acceptance = row.as_object_mut().and_then(|r| r.remove("acceptance"));
        if let Some(Value::String(text)) = acceptance {
            row["acceptance"] = serde_json::from_str(&text).map_err(|_| {
                Error::unavailable("Group membership is temporarily unavailable. Please retry.")
            })?;
        }
    }
    Ok(json!({"terminal":n(&group,"terminalAt")>0,"invitations":invitations}))
}
pub async fn handle(
    ctx: &Context<'_>,
    action: &str,
    data: &Value,
    proof: &RequestProof,
) -> Result<Value> {
    let fields: &[&str] = match action {
        "invite" => &["groupId", "admin", "invitation"],
        "accept" => &["groupId", "admin", "acceptance"],
        "decline" | "revoke" => &["groupId", "admin", "invitationId"],
        _ => &["groupId", "admin"],
    };
    if ![
        "create", "status", "invite", "accept", "decline", "revoke", "dissolve",
    ]
    .contains(&action)
        || !protocol::exact(data, fields, &[])
        || !protocol::valid_group_address(s(data, "groupId"))
        || !protocol::public_key(s(data, "admin"))
    {
        return Err(Error::bad("Invalid group membership request."));
    }
    let signed_action = format!("group:{action}");
    auth::verify_request(&signed_action, data, proof, ctx.now)?;
    if first(
        ctx.db,
        "SELECT 1 FROM RetiredIdentity WHERE publicKey = ?",
        vec![json!(proof.public_key)],
    )
    .await?
    .is_some()
    {
        return Err(Error::new(403, "This identity has been retired."));
    }
    let nonce=execute(ctx.db,"INSERT OR IGNORE INTO RequestNonce(publicKey,nonce,action,expiresAt) SELECT ?,?,?,? WHERE (SELECT COUNT(*) FROM RequestNonce WHERE publicKey = ? AND action LIKE 'group:%' AND expiresAt > ?) < 240",
        vec![json!(proof.public_key),json!(proof.nonce),json!(signed_action),json!(ctx.now.max(proof.timestamp)+AUTH_WINDOW_MS),json!(proof.public_key),json!(ctx.now)]).await?;
    if nonce == 0 {
        return Err(Error::new(
            429,
            "This request was already used or too many group requests were made. Retry shortly.",
        ));
    }
    let group_id = s(data, "groupId");
    let admin = s(data, "admin");
    if ["create", "invite", "revoke", "dissolve"].contains(&action) && proof.public_key != admin {
        return Err(Error::new(403, "Only the group administrator can do that."));
    }
    match action {
        "create" => {
            execute(ctx.db,"INSERT OR IGNORE INTO GroupAuthority(groupId,admin,terminalAt,createdAt) VALUES(?,?,0,?)",vec![json!(group_id),json!(admin),json!(ctx.now)]).await?;
        }
        "invite" => {
            let i = &data["invitation"];
            if !protocol::valid_group_invitation(i, ctx.now)
                || s(i, "groupId") != group_id
                || s(i, "admin") != admin
                || n(i, "expiresAt") <= ctx.now
            {
                return Err(Error::bad("This invitation is invalid or expired."));
            }
            let changed=execute(ctx.db,"INSERT OR IGNORE INTO GroupInvitationStatus(groupId,admin,invitationId,invitee,expiresAt,status) SELECT ?,?,?,?,?,'pending' WHERE EXISTS(SELECT 1 FROM GroupAuthority WHERE groupId = ? AND admin = ? AND terminalAt = 0) AND (SELECT COUNT(*) FROM GroupInvitationStatus WHERE groupId = ? AND admin = ? AND status IN ('pending','accepted') AND expiresAt > ?) < 40",
                vec![json!(group_id),json!(admin),i["id"].clone(),i["invitee"].clone(),i["expiresAt"].clone(),json!(group_id),json!(admin),json!(group_id),json!(admin),json!(ctx.now)]).await?;
            if changed==0&&first(ctx.db,"SELECT 1 FROM GroupInvitationStatus WHERE groupId=? AND admin=? AND invitationId=? AND invitee=?",vec![json!(group_id),json!(admin),i["id"].clone(),i["invitee"].clone()]).await?.is_none() {return Err(Error::new(409,"Group no longer exists or has too many outstanding invitations."));}
        }
        "accept" => {
            let a = &data["acceptance"];
            let i = &a["invitation"];
            if !protocol::valid_group_acceptance(a, ctx.now)
                || s(i, "groupId") != group_id
                || s(i, "admin") != admin
                || s(i, "invitee") != proof.public_key
            {
                return Err(Error::new(403, "Invalid signed invitation acceptance."));
            }
            let changed=execute(ctx.db,"UPDATE GroupInvitationStatus SET status='accepted', acceptance=? WHERE groupId=? AND admin=? AND invitationId=? AND invitee=? AND expiresAt=? AND expiresAt>? AND status='pending' AND EXISTS(SELECT 1 FROM GroupAuthority WHERE groupId=? AND admin=? AND terminalAt=0)",
                vec![json!(js_json(a)),json!(group_id),json!(admin),i["id"].clone(),json!(proof.public_key),i["expiresAt"].clone(),json!(ctx.now),json!(group_id),json!(admin)]).await?;
            if changed==0&&first(ctx.db,"SELECT 1 FROM GroupInvitationStatus WHERE groupId=? AND admin=? AND invitationId=? AND invitee=? AND status='accepted' AND EXISTS(SELECT 1 FROM GroupAuthority WHERE groupId=? AND admin=? AND terminalAt=0)",
                vec![json!(group_id),json!(admin),i["id"].clone(),json!(proof.public_key),json!(group_id),json!(admin)]).await?.is_none() {return Err(Error::new(409,"Group no longer exists, or this invitation expired, was declined, or was revoked."));}
        }
        "decline" | "revoke" => {
            if !protocol::id(s(data, "invitationId")) {
                return Err(Error::bad("Invalid invitation identifier."));
            }
            let mut params = vec![
                json!(if action == "decline" {
                    "declined"
                } else {
                    "revoked"
                }),
                json!(group_id),
                json!(admin),
                data["invitationId"].clone(),
            ];
            if action == "decline" {
                params.push(json!(proof.public_key));
            }
            let changed=execute(ctx.db,&format!("UPDATE GroupInvitationStatus SET status=? WHERE groupId=? AND admin=? AND invitationId=? AND status='pending'{}",if action=="decline"{" AND invitee=?"}else{""}),params).await?;
            if changed == 0 {
                let row=first(ctx.db,"SELECT invitee,status FROM GroupInvitationStatus WHERE groupId=? AND admin=? AND invitationId=?",vec![json!(group_id),json!(admin),data["invitationId"].clone()]).await?;
                if row.as_ref().is_none_or(|r| {
                    (action == "decline" && s(r, "invitee") != proof.public_key)
                        || s(r, "status") == "accepted"
                }) {
                    return Err(Error::new(
                        409,
                        "This invitation was already resolved. Refresh the group.",
                    ));
                }
            }
        }
        "dissolve" => {
            execute(ctx.db,"UPDATE GroupAuthority SET terminalAt=? WHERE groupId=? AND admin=? AND terminalAt=0",vec![json!(ctx.now),json!(group_id),json!(admin)]).await?;
            execute(
                ctx.db,
                "DELETE FROM GroupInvitationStatus WHERE groupId=? AND admin=?",
                vec![json!(group_id), json!(admin)],
            )
            .await?;
            let terminal = first(
                ctx.db,
                "SELECT terminalAt FROM GroupAuthority WHERE groupId=? AND admin=?",
                vec![json!(group_id), json!(admin)],
            )
            .await?;
            if terminal.as_ref().is_none_or(|r| n(r, "terminalAt") == 0) {
                return Err(Error::new(404, "This group has not been registered."));
            }
            let cleanup=async {
                let scope=retention::register(ctx,&json!({"kind":"group","founder":admin,"key":&group_id[6..],"timestamp":ctx.now}),admin,None).await?;
                retention::close(ctx,&scope,Some(admin)).await?;
                retention::purge(ctx,&scope).await?;
                Ok::<(),Error>(())
            }.await;
            if cleanup.is_err() {
                return Err(Error::unavailable(
                    "The group is dissolved, but server cleanup is pending. Retry dissolution; the group stays closed.",
                ));
            }
        }
        _ => {}
    }
    let state = status(ctx, group_id, admin, &proof.public_key).await?;
    if action == "create" && state["terminal"] == true {
        return Err(Error::new(
            409,
            "Group no longer exists. Create a new group instead.",
        ));
    }
    Ok(json!({"success":true,"state":state}))
}
