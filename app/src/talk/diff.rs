//! What an edit changed, line by line, so that a step can show it as the agent made it.

/// Whether a line stayed, came or went.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Sign {
    Same,
    Added,
    Removed,
}

/// The most lines of a side that are compared. Beyond it the old side is shown as gone and the
/// new one as come, which is true and costs nothing.
const MOST: usize = 400;

/// The lines of `new` against those of `old`, in the order they read.
pub fn lines<'a>(old: &'a str, new: &'a str) -> Vec<(Sign, &'a str)> {
    let (was, is): (Vec<&str>, Vec<&str>) = (old.lines().collect(), new.lines().collect());
    if was.len() > MOST || is.len() > MOST {
        let gone = was.into_iter().map(|line| (Sign::Removed, line));
        return gone
            .chain(is.into_iter().map(|line| (Sign::Added, line)))
            .collect();
    }
    // The longest run of lines both sides share, counted from the end of each.
    let wide = is.len() + 1;
    let mut shared = vec![0u16; (was.len() + 1) * wide];
    for a in (0..was.len()).rev() {
        for b in (0..is.len()).rev() {
            shared[a * wide + b] = match was[a] == is[b] {
                true => shared[(a + 1) * wide + b + 1] + 1,
                false => shared[(a + 1) * wide + b].max(shared[a * wide + b + 1]),
            };
        }
    }
    let (mut a, mut b, mut read) = (0, 0, Vec::with_capacity(was.len() + is.len()));
    while a < was.len() && b < is.len() {
        if was[a] == is[b] {
            read.push((Sign::Same, is[b]));
            (a, b) = (a + 1, b + 1);
        } else if shared[(a + 1) * wide + b] >= shared[a * wide + b + 1] {
            read.push((Sign::Removed, was[a]));
            a += 1;
        } else {
            read.push((Sign::Added, is[b]));
            b += 1;
        }
    }
    read.extend(was[a..].iter().map(|line| (Sign::Removed, *line)));
    read.extend(is[b..].iter().map(|line| (Sign::Added, *line)));
    read
}

/// What is worth reading of a change: the lines that came or went, with `around` lines that
/// stayed on each side of them, and no more than `most` in all. The second is how many lines
/// of the change were left out.
pub fn brief<'a>(
    all: &[(Sign, &'a str)],
    around: usize,
    most: usize,
) -> (Vec<(Sign, &'a str)>, usize) {
    let changed: Vec<usize> = (0..all.len())
        .filter(|at| all[*at].0 != Sign::Same)
        .collect();
    let near = |at: usize| changed.iter().any(|change| change.abs_diff(at) <= around);
    let kept: Vec<(Sign, &str)> = (0..all.len())
        .filter(|at| near(*at))
        .map(|at| all[at])
        .collect();
    let left = kept.len().saturating_sub(most);
    (kept.into_iter().take(most).collect(), left)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_change_reads_as_what_went_and_what_came() {
        let old = "<h1>Pay</h1>\n<p>Total</p>\n<button>Pay</button>\n";
        let new = "<h1>Pay</h1>\n<p>Total</p>\n<p>Free shipping</p>\n<button>Pay now</button>\n";
        let read = lines(old, new);
        assert_eq!(
            read,
            [
                (Sign::Same, "<h1>Pay</h1>"),
                (Sign::Same, "<p>Total</p>"),
                (Sign::Removed, "<button>Pay</button>"),
                (Sign::Added, "<p>Free shipping</p>"),
                (Sign::Added, "<button>Pay now</button>"),
            ]
        );
        // A new file has only what came.
        assert!(
            lines("", "a\nb")
                .iter()
                .all(|(sign, _)| *sign == Sign::Added)
        );
        assert!(lines("a", "a").iter().all(|(sign, _)| *sign == Sign::Same));
    }

    #[test]
    fn only_what_is_near_a_change_is_read_and_not_too_much_of_it() {
        let old: String = (0..40).map(|n| format!("line {n}\n")).collect();
        let new = old.replace("line 20\n", "line twenty\n");
        let all = lines(&old, &new);
        let (read, left) = brief(&all, 2, 12);
        assert_eq!((read.len(), left), (6, 0));
        assert_eq!(read[0], (Sign::Same, "line 18"));
        assert_eq!(read[2], (Sign::Removed, "line 20"));
        assert_eq!(read[3], (Sign::Added, "line twenty"));
        let (read, left) = brief(&all, 2, 4);
        assert_eq!((read.len(), left), (4, 2));
        // Very long sides are not compared: all of the old went, all of the new came.
        let long: String = (0..500).map(|n| format!("{n}\n")).collect();
        assert_eq!(lines(&long, "x").len(), 501);
    }
}
