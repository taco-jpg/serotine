//! Browser and installed UI. React remains the host renderer for interoperability
//! with mounted providers, refs and navigation. All element names and props are
//! chosen here. Text nodes are passed as children, never interpolated as HTML.
use crate::envelope::{Result, dict, get};
use js_sys::{Array, Function};
use wasm_bindgen::prelude::*;

type Js = JsValue;
struct View {
    components: Js,
    create: Function,
}
impl View {
    fn new(components: Js) -> Result<Self> {
        Ok(Self {
            create: get(&components, "createElement")?.dyn_into()?,
            components,
        })
    }
    fn tag(&self, tag: &str, props: &[(&str, Js)], children: &[Js]) -> Result<Js> {
        let kind = if tag.starts_with(char::is_uppercase) {
            get(&self.components, tag)?
        } else {
            tag.into()
        };
        let args = Array::of2(&kind, &dict(props)?.into());
        for c in children {
            args.push(c);
        }
        self.create.apply(&Js::UNDEFINED, &args)
    }
    fn icon(&self, component: &str) -> Result<Js> {
        self.tag(component, &[], &[])
    }
    fn span(&self, class: &str, children: &[Js]) -> Result<Js> {
        self.tag("span", &[("className", class.into())], children)
    }
}
fn attr(b: bool) -> Js {
    if b { Js::TRUE } else { Js::UNDEFINED }
}
fn string(v: &Js, k: &str) -> Result<String> {
    Ok(get(v, k)?.as_string().unwrap_or_default())
}
fn count(v: &Js, k: &str) -> Result<u32> {
    Ok(get(v, k)?.as_f64().unwrap_or(0.) as u32)
}

/// No account object or keys enter the welcome panel.
#[wasm_bindgen(js_name=renderWelcome)]
pub fn welcome(components: Js, actions: Js, href: String) -> Result<Js> {
    let ui = View::new(components)?;
    if actions.is_null() || actions.is_undefined() {
        return ui.tag(
            "p",
            &[
                ("role", "status".into()),
                ("className", "m-auto text-sm text-muted-foreground".into()),
            ],
            &["Opening your inbox…".into()],
        );
    }
    let peer = get(&ui.components, "peerOnly")?.is_truthy();
    let compact = count(&actions, "count")? > 0;
    let unread = count(&actions, "unread")?;
    let logo = ui.tag("AppLogo", &[("compact", true.into())], &[])?;
    let link = ui.tag(
        "Link",
        &[("href", href.into())],
        &[ui.icon("Bookmark")?, "Message yourself".into()],
    )?;
    let add = get(&actions, "addContact")?;
    let invite = get(&actions, "invite")?;
    let children = if compact {
        let title = ui.tag(
            "h1",
            &[("className", "sr-only".into())],
            &["Select a conversation".into()],
        )?;
        let status = match unread {
            0 => "You’re all caught up.".to_owned(),
            1 => "You have 1 unread message.".to_owned(),
            n => format!("You have {n} unread messages."),
        };
        let live = ui.tag(
            "p",
            &[("role", "status".into()), ("className", "sr-only".into())],
            &[status.into()],
        )?;
        let shortcut = get(&actions, "shortcut")?;
        let kbd = if shortcut.is_truthy() {
            ui.tag("kbd", &[], &[shortcut])?
        } else {
            Js::NULL
        };
        let mut items = Vec::new();
        for (callback, icon, label, extra) in [
            (add, "UserRoundPlus", "Add contact", Js::NULL),
            (get(&actions, "search")?, "Search", "Search", kbd),
            (invite, "QrCode", "Invite a friend", Js::NULL),
        ] {
            let button = ui.tag(
                "button",
                &[("type", "button".into()), ("onClick", callback)],
                &[ui.icon(icon)?, label.into(), extra],
            )?;
            items.push(ui.tag("li", &[], &[button])?);
        }
        if !peer {
            items.push(ui.tag("li", &[], &[link])?);
        }
        vec![logo, title, live, ui.tag("ul", &[], &items)?]
    } else {
        let quiet = Js::from_str(
            "bg-card text-foreground shadow-[var(--lift)] hover:bg-card hover:text-primary",
        );
        let buttons = [
            ui.tag(
                "Button",
                &[("onClick", add)],
                &[ui.icon("UserRoundPlus")?, "Add contact".into()],
            )?,
            ui.tag(
                "Button",
                &[("onClick", invite), ("className", quiet.clone())],
                &[ui.icon("QrCode")?, "Invite a friend".into()],
            )?,
            if peer {
                Js::NULL
            } else {
                ui.tag(
                    "Button",
                    &[("asChild", Js::TRUE), ("className", quiet)],
                    &[link],
                )?
            },
        ];
        vec![
            logo,
            ui.tag("h1", &[], &["Start a conversation".into()])?,
            ui.tag(
                "p",
                &[],
                &[
                    if peer {"Add each other as contacts, then open the chat and exchange connection codes. Both devices must stay online."} else {"Add someone with their address or QR code, or invite a friend with yours."}
                        .into(),
                ],
            )?,
            ui.tag("div", &[("className", "welcome-actions".into())], &buttons)?,
        ]
    };
    ui.tag(
        "div",
        &[
            ("className", "welcome".into()),
            ("data-serotine-view", "rust".into()),
        ],
        &children,
    )
}

fn status_icon(ui: &View, props: &Js, delivery: &str) -> Result<Js> {
    if get(props, "failed")?.is_truthy() {
        ui.tag(
            "CircleAlertSmall",
            &[
                ("className", "text-destructive".into()),
                ("aria-label", "Delivery issue in this conversation".into()),
            ],
            &[],
        )
    } else if !get(props, "outgoing")?.is_truthy()
        || string(props, "kind")? == "self"
        || delivery == "received"
    {
        Ok(Js::NULL)
    } else if delivery == "pending" {
        ui.tag("ClockSmall", &[("aria-label", "Queued".into())], &[])
    } else {
        ui.tag(
            "Ticks",
            &[
                ("double", (delivery != "sent").into()),
                ("aria-label", delivery.into()),
                ("data-read", attr(delivery == "read")),
            ],
            &[],
        )
    }
}

#[wasm_bindgen(js_name=renderRow)]
pub fn row(components: Js, props: Js) -> Result<Js> {
    let ui = View::new(components)?;
    let unread = count(&props, "unread")?;
    let compact = get(&props, "collapsed")?.is_truthy();
    let selected = get(&props, "selected")?.is_truthy();
    let current = if selected {
        "page".into()
    } else {
        Js::UNDEFINED
    };
    let archived = get(&props, "archived")?.is_truthy();
    let muted = get(&props, "muted")?.is_truthy();
    let name = string(&props, "name")?;
    let href = get(&props, "href")?;
    let avatar = get(&props, "avatar")?;
    let mut badge = Js::NULL;
    let mut label = name.clone();
    if archived {
        label.push_str(", archived");
    }
    if unread > 0 {
        let count = if unread > 99 {
            "99+".to_owned()
        } else {
            unread.to_string()
        };
        let spoken = format!("{unread} unread messages");
        label.push_str(&format!(", {spoken}"));
        let aria = if compact {
            ("aria-hidden", "true".into())
        } else {
            ("aria-label", spoken.into())
        };
        badge = ui.tag(
            "span",
            &[
                aria,
                ("className", "count-badge".into()),
                ("data-muted", attr(muted)),
            ],
            &[count.into()],
        )?;
    }
    if compact {
        return ui.tag(
            "Link",
            &[
                ("className", "rail-chat".into()),
                ("href", href),
                ("title", name.into()),
                ("aria-current", current),
                ("aria-label", label.into()),
            ],
            &[avatar, badge],
        );
    }
    let mut top = vec![ui.span("chat-row-name", &[name.into()])?];
    for (enabled, icon, title) in [
        (archived, "ArchiveSmall", "Archived"),
        (muted, "BellOffSmall", "Muted"),
    ] {
        if enabled {
            top.push(ui.tag(
                icon,
                &[
                    ("aria-label", title.into()),
                    ("className", "chat-row-flag".into()),
                ],
                &[],
            )?);
        }
    }
    let timestamp = get(&props, "timestamp")?;
    if !timestamp.is_undefined() {
        top.push(ui.span(
            "chat-row-time",
            &[
                status_icon(&ui, &props, &string(&props, "delivery")?)?,
                ui.tag("ListTime", &[("timestamp", timestamp)], &[])?,
            ],
        )?);
    }
    let mut preview = Vec::new();
    let group = string(&props, "groupStatus")?;
    if !group.is_empty() {
        preview.push(ui.span("text-destructive", &[format!("{group} · ").into()])?);
    }
    let author = string(&props, "author")?;
    let place = string(&props, "place")?;
    let prefix = match (author.is_empty(), place.is_empty()) {
        (true, true) => None,
        (false, true) => Some(format!("{author}: ")),
        (true, false) => Some(format!("{place}: ")),
        (false, false) => Some(format!("{author} in {place}: ")),
    };
    if let Some(text) = prefix {
        preview.push(ui.tag("span", &[], &[text.into()])?);
    }
    preview.extend([get(&props, "icon")?, get(&props, "preview")?]);
    let text = ui.span(
        "chat-row-text",
        &[
            ui.span("chat-row-line", &top)?,
            ui.span(
                "chat-row-line",
                &[ui.span("chat-row-preview", &preview)?, badge],
            )?,
        ],
    )?;
    let link = ui.tag(
        "Link",
        &[
            ("href", href),
            ("aria-current", current),
            ("className", "chat-row-link".into()),
        ],
        &[avatar, text],
    )?;
    ui.tag(
        "div",
        &[
            ("className", "chat-row".into()),
            ("data-selected", attr(selected)),
            ("data-unread", attr(unread > 0)),
            ("data-serotine-view", "rust".into()),
        ],
        &[link, get(&props, "actions")?],
    )
}
