//! Writes one of the person's agents with their own coding agent: the person says what they
//! want, and the agent creator skill says how such an agent is written. It is one turn of a
//! read role, in the same sandbox as any conversation, and what comes back is a draft for
//! the person to read and change.

use std::path::PathBuf;

use anyhow::Result;
use futures::channel::mpsc::{UnboundedReceiver, unbounded};
use tori::CancelToken;
use yokai::chat::diagnose::{self, Menu};
use yokai::chat::team::Member;
use yokai::chat::{Chat, Choice, Entry, Reply, Role, Update};

use super::{host, start_runtime};
use crate::talk::said;

/// The block the agent writes its file in.
const BLOCK: &str = "```agent";
/// What a draft is kept under until the person keeps it.
const DRAFT: &str = "draft";

/// What is heard while an agent is written.
pub enum Drafted {
    /// What the agent wrote so far.
    Words(String),
    /// The agent as a member, with what the agent said to the person about it. Or why
    /// there is none.
    Done(Result<(Member, String), String>),
}

/// What the agent that writes is told: the skill, the person's other agents by their first
/// line, and the agent to change when there is one.
pub fn brief(skill: &str, others: &[(String, String)], current: Option<&Member>) -> String {
    use std::fmt::Write as _;
    let mut told = format!("{}\n", skill.trim());
    told.push_str("\n## The person's other agents\n\n");
    if others.is_empty() {
        told.push_str("They have none yet.\n");
    }
    for (name, makes) in others {
        let _ = writeln!(
            told,
            "- {}: {}",
            name.trim(),
            makes.trim().replace("**", "")
        );
    }
    if let Some(current) = current {
        let _ = write!(
            told,
            "\n## The agent to change\n\n{BLOCK}\n{}```\n",
            current.written()
        );
    }
    told
}

/// The agent an answer holds: the file in its `agent` block, read as Yokai reads a member.
/// The words outside the block are what the agent says to the person.
pub fn read(answer: &str) -> Result<(Member, String), String> {
    let none = || {
        let says = answer.lines().find(|line| !line.trim().is_empty());
        match says {
            Some(says) => format!("It wrote no agent, and said: {}", says.trim()),
            None => "It wrote no agent.".to_string(),
        }
    };
    // An agent that speaks before it works joins the block to its words.
    let open = answer.find(BLOCK).ok_or_else(none)?;
    let after = &answer[open + BLOCK.len()..];
    let file = after.split_once('\n').map_or("", |(_, file)| file);
    let mut end = file.len();
    let mut at = 0;
    for line in file.split_inclusive('\n') {
        if line.trim() == "```" {
            end = at;
            break;
        }
        at += line.len();
    }
    let member = Member::read(DRAFT, &file[..end]).map_err(|why| format!("{why:#}"))?;
    let rest = file[end..].trim_start_matches(|c: char| c == '`' || c.is_whitespace());
    let says = format!("{}\n{rest}", answer[..open].trim());
    Ok((member, says.trim().to_string()))
}

/// Asks the agent of `choice` for an agent. `told` is the [`brief`] and `words` what the
/// person wants. What it writes is heard as it is written.
pub fn write(
    choice: Choice,
    folders: Vec<PathBuf>,
    told: String,
    words: String,
    cancel: CancelToken,
) -> Result<UnboundedReceiver<Drafted>> {
    let (tell, heard) = unbounded();
    start_runtime()?.spawn(async move {
        let say = |drafted| drop(tell.unbounded_send(drafted));
        let done = async {
            // The folder is there before the sandbox is made: its rules name the folder
            // as it really is, links followed, which a folder that is missing cannot say.
            let folder = folders.first().cloned().unwrap_or_default();
            std::fs::create_dir_all(&folder).map_err(|why| why.to_string())?;
            let host = host(&folders).map_err(|why| format!("{why:#}"))?;
            let mut chat = Chat::new(folder, Role::Read, choice).with_artifacts(false);
            if let Some(mode) = yokai::chat::confine::reading_mode(&chat.choice().agent) {
                chat = chat.with_session_option("Mode", mode);
            }
            chat.instruct(told);
            let hear = |thread: &yokai::chat::Thread, update: Update| {
                let (Update::Added(at) | Update::Changed(at)) = update else {
                    return;
                };
                if matches!(thread.entries().get(at), Some(Entry::Agent { .. })) {
                    say(Drafted::Words(thread.last_answer()));
                }
            };
            let reply = chat.say(&host.connector, words, cancel, hear).await;
            match reply.map_err(|why| format!("{why:#}"))? {
                Reply::Answered { text, .. } => read(&text),
                Reply::Stopped { .. } => Err("Stopped before the agent was written.".into()),
                Reply::Failed { summary } => {
                    let why = diagnose::turn(&summary, chat.choice(), &Menu::default());
                    // What the agent itself reported says more than the kind of failure.
                    let detail = why
                        .detail
                        .as_deref()
                        .and_then(|detail| detail.lines().next());
                    let detail = detail.map(|detail| format!(" ({})", detail.trim()));
                    Err(format!(
                        "{}. {}{}",
                        why.title,
                        why.summary,
                        detail.unwrap_or_default()
                    ))
                }
            }
        };
        let done = done.await;
        say(Drafted::Done(done));
    });
    Ok(heard)
}

/// What an answer says to the person while it is still being written: its words without
/// the file.
pub fn so_far(answer: &str) -> String {
    let words = answer.split(BLOCK).next().unwrap_or_default();
    said(words)
}

#[cfg(test)]
mod tests {
    use super::*;

    const ANSWER: &str = "Um agente que mantém o glossário.```agent\n---\nname: Glossary\n---\nYou are the **glossary keeper** of this canvas. Keep one note of terms.\n\nThe glossary is done when every term is in it once.\n```\nAssumi um glossário por canvas.";

    #[test]
    fn an_answer_holds_an_agent_and_words_for_the_person() {
        let (member, says) = read(ANSWER).unwrap();
        assert_eq!((member.name.as_str(), member.leads), ("Glossary", false));
        assert!(member.does.starts_with("You are the **glossary keeper**"));
        assert!(member.does.ends_with("in it once."));
        assert_eq!(
            says,
            "Um agente que mantém o glossário.\nAssumi um glossário por canvas."
        );
        // Still being written, the person reads its words and not the file.
        assert_eq!(so_far(&ANSWER[..60]), "Um agente que mantém o glossário.");
        // A block that never closes is read to its end, and one that leads says so.
        let open = "```agent\n---\nname: Lead\nleads: true\n---\nYou are the **lead**.";
        assert!(read(open).unwrap().0.leads);
        // What cannot be an agent says why, in words for the person.
        assert_eq!(
            read("I need to know more.\n").unwrap_err(),
            "It wrote no agent, and said: I need to know more."
        );
        assert!(
            read("```agent\n---\nname: A\n---\n\n```")
                .unwrap_err()
                .contains("what it does")
        );
    }

    /// AGENT=claude cargo test a_real_agent_writes -- --ignored --nocapture
    ///
    /// The person describes an agent in their own language, and then asks for a change.
    #[tokio::test]
    #[ignore = "asks a real agent"]
    async fn a_real_agent_writes_an_agent_and_changes_it() {
        use futures::StreamExt as _;
        let agent = std::env::var("AGENT").unwrap_or("claude".into());
        let work = tempfile::tempdir().unwrap();
        let team = crate::settings::Settings::default().team();
        let others: Vec<(String, String)> = (team.members().iter())
            .map(|member| {
                let first = member.does.lines().next().unwrap_or_default();
                (member.name.clone(), first.to_string())
            })
            .collect();
        let ask = async |words: &str, current: Option<&Member>| {
            let told = brief(crate::settings::agent_creator(), &others, current);
            let choice = Choice {
                agent: agent.clone(),
                model: std::env::var("MODEL").ok(),
                effort: Some(std::env::var("EFFORT").unwrap_or("low".into())),
            };
            let folders = vec![work.path().to_path_buf()];
            let mut heard = write(choice, folders, told, words.into(), CancelToken::new()).unwrap();
            loop {
                if let Drafted::Done(done) = heard.next().await.unwrap() {
                    break done.unwrap();
                }
            }
        };
        let wish = "Quero um agente que confere a acessibilidade de cada protótipo do canvas \
                    e deixa uma nota ao lado de cada problema.";
        let (first, says) = ask(wish, None).await;
        println!("{says}\n---\n{}", first.written());
        assert!(first.does.starts_with("You are the **"), "{}", first.does);
        assert!(first.does.contains(" done when "), "{}", first.does);
        assert!(first.does.len() < 1100 && !first.leads);
        assert!(team.find(&first.name).is_none(), "a name of its own");
        let (changed, says) = ask("Cite a regra da WCAG em cada nota.", Some(&first)).await;
        println!("{says}\n---\n{}", changed.written());
        assert_eq!(changed.name, first.name, "it keeps its name");
        assert!(changed.does.contains("WCAG"));
    }

    #[test]
    fn the_one_that_writes_is_told_the_skill_and_who_else_there_is() {
        let others = [(
            "Research".to_string(),
            "You are the **researcher**.".to_string(),
        )];
        let new = brief("# Write an agent\n", &others, None);
        assert!(new.starts_with("# Write an agent\n\n## The person's other agents\n\n"));
        assert!(new.contains("- Research: You are the researcher.\n"));
        assert!(!new.contains("The agent to change"));
        assert!(brief("x", &[], None).contains("They have none yet."));
        let (current, _) = read(ANSWER).unwrap();
        let change = brief("x", &others, Some(&current));
        assert!(change.contains("## The agent to change\n\n```agent\n---\nname: Glossary\n"));
        assert!(change.trim_end().ends_with("in it once.\n```"));
    }
}
