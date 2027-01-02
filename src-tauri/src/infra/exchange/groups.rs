//! EWS ExpandDL is opt-in. Only contact the configured HTTPS host, without redirects.
use super::{client, CalendarError, Result, BAD};
use crate::domain::pages::{
    calendar::Account,
    mail::search::{Contact, Hits, Search},
};
use serde::Deserialize;
use std::{
    collections::HashSet,
    sync::atomic::{AtomicBool, Ordering},
    time::Duration,
};

pub fn expand(account: &Account, cancel: &AtomicBool, request: &Search) -> Result<Hits> {
    if account.policy_key.is_empty() || !request.directory || cancel.load(Ordering::Acquire) {
        return Err(BAD);
    }
    let login = &account.credentials;
    let (agent, _, auth) = client(login)?;
    let body = format!(
        r#"<s:Envelope xmlns:s="http://schemas.xmlsoap.org/soap/envelope/" xmlns:m="http://schemas.microsoft.com/exchange/services/2006/messages" xmlns:t="http://schemas.microsoft.com/exchange/services/2006/types"><s:Body><m:ExpandDL><t:Mailbox><t:EmailAddress>{}</t:EmailAddress></t:Mailbox></m:ExpandDL></s:Body></s:Envelope>"#,
        quick_xml::escape::escape(&request.query)
    );
    let mut response = agent
        .post(format!("https://{}/EWS/Exchange.asmx", login.server))
        .header("Authorization", auth.as_str())
        .header("Content-Type", "text/xml; charset=utf-8")
        .header(
            "SOAPAction",
            r#""http://schemas.microsoft.com/exchange/services/2006/messages/ExpandDL""#,
        )
        .config()
        .timeout_global(Some(Duration::from_secs(12)))
        .build()
        .send(body.as_bytes())
        .map_err(|_| CalendarError::Network)?;
    if response.status().as_u16() != 200 || cancel.load(Ordering::Acquire) {
        return Err(BAD);
    }
    let bytes = response
        .body_mut()
        .with_config()
        .limit(4_194_304)
        .read_to_vec()
        .map_err(|_| BAD)?;
    parse(&bytes)
}

#[derive(Deserialize)]
struct Envelope {
    #[serde(rename = "Body")]
    body: Body,
}
#[derive(Deserialize)]
struct Body {
    #[serde(rename = "ExpandDLResponse")]
    response: Response,
}
#[derive(Deserialize)]
struct Response {
    #[serde(rename = "ResponseMessages")]
    messages: Messages,
}
#[derive(Deserialize)]
struct Messages {
    #[serde(rename = "ExpandDLResponseMessage")]
    message: Expansion,
}
#[derive(Deserialize)]
struct Expansion {
    #[serde(rename = "@ResponseClass")]
    class: String,
    #[serde(rename = "ResponseCode")]
    code: String,
    #[serde(rename = "DLExpansion")]
    list: List,
}
#[derive(Deserialize)]
struct List {
    #[serde(rename = "@IncludesLastItemInRange")]
    complete: Option<bool>,
    #[serde(rename = "Mailbox", default)]
    members: Vec<Member>,
}
#[derive(Deserialize)]
#[serde(rename_all = "PascalCase")]
struct Member {
    #[serde(default)]
    name: String,
    email_address: String,
}

fn parse(bytes: &[u8]) -> Result<Hits> {
    let envelope: Envelope = quick_xml::de::from_reader(bytes).map_err(|_| BAD)?;
    let result = envelope.body.response.messages.message;
    if result.class != "Success" || result.code != "NoError" || result.list.complete == Some(false)
    {
        return Err(BAD);
    }
    let mut seen = HashSet::new();
    let mut hits = Hits::default();
    for member in result.list.members {
        let person = Contact::new(&member.name, &member.email_address).ok_or(BAD)?;
        if seen.insert(person.address.to_ascii_lowercase()) {
            hits.contacts.push(person);
        }
    }
    Ok(hits)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn only_complete_expansions_are_shown_and_addresses_are_unique() {
        let xml = r#"<s:Envelope xmlns:s="soap" xmlns:m="msg" xmlns:t="types"><s:Body><m:ExpandDLResponse><m:ResponseMessages><m:ExpandDLResponseMessage ResponseClass="Success"><m:ResponseCode>NoError</m:ResponseCode><m:DLExpansion IncludesLastItemInRange="true"><t:Mailbox><t:Name>R &amp; D</t:Name><t:EmailAddress>rd@example.org</t:EmailAddress></t:Mailbox><t:Mailbox><t:EmailAddress>RD@example.org</t:EmailAddress></t:Mailbox></m:DLExpansion></m:ExpandDLResponseMessage></m:ResponseMessages></m:ExpandDLResponse></s:Body></s:Envelope>"#;
        let hits = parse(xml.as_bytes()).unwrap();
        assert_eq!(hits.contacts.len(), 1);
        assert_eq!(hits.contacts[0].name, "R & D");
        for bad in [
            xml.replace("true", "false"),
            xml.replace("NoError", "ErrorAccessDenied"),
            xml.replace("rd@example.org", "invalid"),
        ] {
            assert!(parse(bad.as_bytes()).is_err());
        }
        assert!(Search::group("s".into(), "x@y.org</t:EmailAddress>".into()).is_err());
    }
}
