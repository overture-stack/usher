#!/usr/bin/env bash
# Mechanical checks for the defect classes recorded in
# .dev/docs/atlas/roadmap/doc-review-patterns.md and terminology-usage.md.
#
# Run before prose leaves your hands, the way the dash check already is.
# Knowing a rule does not fire while composing; running a command does.
#
#   bash .dev/check-prose.sh            # whole corpus
#   bash .dev/check-prose.sh FILE...    # just these
#
# Covers only the greppable classes. The ones needing a reader deciding
# whether a sentence can be understood are not here and cannot be.
#
# Class B is the worked example of that boundary, and was tried here rather
# than assumed impossible. A demonstrative followed by a noun resolves itself
# ("This is the hybrid pattern"); one followed by a bare adjective does not.
# That shape is greppable and it matched six times, of which one was a real
# defect: whether a referent is ambiguous depends on the preceding sentence
# offering more than one candidate, which no pattern can see. Five false
# alarms per run teaches people to skip the output, so the check was removed
# and the class stays a reading one.
#
# A file that documents a defect quotes it, so the files describing these
# rules are excluded from the rules they describe.
#
# WHY A CHECK IS WORTH WRITING BEFORE THERE IS A REASON TO SUSPECT ANYTHING.
# Every correction to this corpus during the exchange that produced the
# self-speak pattern came from running something, and none from rereading,
# including in files edited minutes earlier that contained the rule being
# broken. The later ones came from a check refusing input rather than from
# anyone forming a hypothesis, which is the weaker requirement and the point:
# deliberate probing needs someone to suspect something first, and a check
# refusing input needs nobody to suspect anything.
#
# Two defects here were found by the act of writing a test rather than by
# anything the test then caught. The retired-terms pattern matched only
# lowercase, so a retired term opening a sentence had passed every run since it
# was written; its fixture case was the one that did not exist. A clean corpus
# afterwards is luck rather than evidence that nothing was hiding.

set -uo pipefail
cd "$(dirname "$0")/.." || exit 1

FILES=()
if [ $# -gt 0 ]; then
  FILES=("$@")
else
  # bash 3.2 on macOS has no mapfile. A file renamed or deleted in the working
  # tree stays tracked until the change is committed, so git still lists it and
  # the first open() of it would crash a pattern block; only files that exist
  # are checked. Files named on the command line are not filtered, so a typo
  # there is loud rather than skipped.
  while IFS= read -r f; do [ -f "$f" ] && FILES+=("$f"); done < <(
    { git ls-files '*.md'; git ls-files --others --exclude-standard '*.md'; } \
      | grep -v '^.dev/sessions/' | sort -u
  )
fi

found=0
report() { # name, regex, note, [exclude-path-substring ...]
  local hits name="$1" re="$2" note="$3"; shift 3
  hits=$(grep -HnEI "$re" "${FILES[@]}" 2>/dev/null) || return 0
  local ex
  for ex in "$@"; do hits=$(printf '%s\n' "$hits" | grep -v -- "$ex" || true); done
  [ -z "$hits" ] && return 0
  found=1
  printf '\n== %s ==\n%s\n   -> %s\n' "$name" "$hits" "$note"
}

# All four forms agentics' writing-style.md bans: the em dash, the en dash, a
# double hyphen standing in for a dash, and a space-hyphen-space connector. The
# last needs a non-space character before it, so a bullet marker at the start of
# a line passes, and no table pipe on either side, so an empty cell passes.
report "em dash, en dash or spaced dash" \
  '—|–| --( |$)|[^[:space:]|] - [^|]' \
  "no dashes as prose punctuation in persisted content"

# A bare auxiliary standing in for a verb phrase stated in an earlier clause.
# "an OR of ANDs, which does." leaves the reader to fetch "reaches depth 2"
# from across a semicolon and a change of subject, and reads as fluent English
# while doing it, so nothing prompts the re-read it needs. Caught by a reader
# rather than by this file, which is why it is here now.
report "a verb standing in for a phrase stated elsewhere" \
  ', which (does|did|is|was|has|had|can|could|will|would)[.;,]' \
  "say the verb phrase again rather than pointing back at it"

# Multi-word patterns cannot be line-based. The corpus hard-wraps at 98
# characters, so any phrase longer than a few words is routinely split across
# two lines and a line-based grep reports nothing. Found by a class L instance
# sitting in the corpus while this script called the file clean.
#
# Single newlines become spaces so a phrase can match across the wrap. Blank
# lines are kept, so a match cannot span a paragraph break. The substitution is
# one character for one character, so offsets still map back to line numbers.
#
# The pattern count in the summary is derived rather than maintained. It read
# 13 while the file held 14, because a hand-kept number drifts the moment
# anyone adds a check and looks authoritative the whole time.
PATTERN_COUNT_FILE=$(mktemp)
export PATTERN_COUNT_FILE
trap 'rm -f "$PATTERN_COUNT_FILE"' EXIT

python3 - "${FILES[@]}" <<'ENDPY'
import re, sys

CHECKS = [
    ("class L: correction pointing at a draft",
     # the phrasing varies more than a fixed list of nouns captures: two
     # instances were missed for saying "earlier text here" and "previously
     # recorded" where the pattern expected "an earlier version of this file".
     # Matched instead on the shape: a self-reference near a reporting verb.
     r"[Ee]arlier (version|draft|form|note|text|wording|copy)s? (of (this|the) "
     r"(file|document|section|design|model|note|table|list|row|entry|paragraph|item|page|rule|clause|matrix)|here|above|in this)"
     r"|[Ee]arlier (version|draft|form|note|text|wording)s? \w{0,12} ?"
     r"(said|had|asserted|used|called|recorded|described|stated|implied|proposed|computed"
     r"|ended|listed|named|put|set|gave|required|included|excluded|omitted|placed|marked|scoped|treated)"
     r"|[Pp]reviously (recorded|stated|said|asserted|described|read|implied)"
     r"|was (recorded|described|stated) as|used to (say|read|be|assert)"
     r"|[Tt]his (document|file|section) previously",
     "reject the option, not the draft: 'Rejected: X' rather than 'this used to say X'",
     ()),
    ("self-speak: the document explaining why it says a thing",
     # Class L's sibling, split by tense: L is the document narrating its own
     # past, this is the document justifying its own present. Both are the
     # author's reasoning left in the text, which is why they read as thinking
     # aloud rather than as a specification.
     #
     # The fact wrapped in the justification is almost always worth keeping, so
     # the fix is to unwrap rather than delete: "written down because truncating
     # collapses the ordering" becomes "truncating collapses the ordering".
     #
     # WHAT BOUNDS THIS CHECK IS THE ADDRESSEE, NOT A LIST OF EXCEPTIONS.
     # A pattern over prose sees words and cannot see who a sentence is
     # addressed to, or what its "here" points at. Every false positive found
     # so far is that one property wearing a different face, so a new one is
     # predicted rather than surprising:
     #
     #   "only worth having if the key has the same blast radius"
     #       addressed to a property of the system
     #   "if a consideration is worth stating, state it as a separate point"
     #       addressed to a reader about their own future writing
     #   "attribution belongs in git history"
     #       addressed to whoever decides where content goes
     #   "what lets `plane` live here rather than on each capability"
     #       "here" is a column in the schema, not a place in this file
     #
     # Only the first is excluded by the pattern, because only it has a fixed
     # word. The rest are a reading step the check cannot absorb, which is why
     # this is candidate-raising and not a defect count.
     #
     # AND A HIT CAN BE A KEEPER. A self-referential clause survives when it
     # constrains a future edit to the document and goes when it only explains
     # the present one: "stated here rather than left to the checker's path
     # list, since a boundary that exists only as a script scope is invisible
     # to everyone reading the rule" loses its instruction if unwrapped.
     # Measured from two directions: thirty hits here were all defects, while
     # the placement subclass in the agentics corpus was four for four keepers.
     # A corpus whose subject is where things go has placement clauses that are
     # all real constraints.
     #
     # "worth having" is the one exclusion with a fixed word, and it earns it:
     # four of its five uses here mean the property is worth having, so
     # including it cost four false positives for one real hit.
     r"\bworth (stating|recording|noting|naming|writing)\b"
     r"|\bwritten down because\b"
     r"|\b(is|are) (stated|recorded|written|noted|named|listed)( here)? (rather than|because)\b"
     r"|\b(stating|recording|noting|saying) (it|this|that) because\b"
     r"|\bthe part worth (recording|stating|knowing|noting)\b"
     r"|\b(that|this) is why it is (recorded|stated|written|named|listed)\b"
     r"|\brecorded here rather than\b"
     r"|\bremoved rather than renamed\b",
     "unwrap it: keep the fact, drop the account of why the document contains it",
     ("terminology-usage", "doc-review-patterns")),
    ("compression template: <noun> semantics",
     r"[a-z] semantics\b",
     "almost always means 'the rule for X' or 'how X behaves'. Say which",
     ("terminology-usage",)),
    ("a field where only its name can be meant",
     r"\b(the|that|this|a|each|its|their) fields? (is|are) ([a-z][a-z-]* ){0,2}"
     r"(config|configuration|configured|stored|passed|sent|set)\b"
     r"|\b(configured|stored|passed|supplied) field\b(?! (name|condition))",
     "configuration stores names, since a name is what identifies the same field across every record",
     ("terminology-usage", "doc-review-patterns")),
    # Four senses had accumulated. Catalogue keeps the one it has in Arranger,
    # a body of data a service holds, where bare is Usher's unit and Arranger's
    # `catalogueId` container is qualified. Where it had come to mean a list of
    # events, the plain word replaces it. The capability vocabulary is a defined
    # term and keeps its own word, which is why plainness stops at the glossary
    # door: sweeping it there too produced two words for one thing. Lives here
    # rather than with the retired terms because every phrasing below can wrap.
    ("catalogue in a sense it no longer carries",
     r"[Uu]sher'?s? catalogue"
     r"|catalogue of (capabilit|auditable|event)"
     r"|(capability|event|permission|capabilities) catalogue"
     r"|catalogue (rather than|, not) policy"
     r"|catalogu(ed|ing)\b",
     "catalogue is a body of data; where a list is meant, write list",
     ("terminology-usage",)),
    # The no-names rule is about people, so agent attribution slips past it while
    # being the same defect and a worse one: it dates the document to a
    # conversation, it reads as stronger evidence than the verifiable claim it
    # displaced, and the agent it cites is not a stable referent. Recording a
    # limit on the evidence is not attribution and must keep passing.
    ("who confirmed it, where what was established belongs",
     r"(confirmed|acknowledged|answered|agreed|verified|reviewed) by (the |a |an )?"
     r"[A-Za-z-]{0,14} ?(owner|agent|session|peer|maintainer)\b"
     r"|[Pp]er the [A-Za-z-]{0,14} ?owner\b"
     r"|taken second-hand"
     r"|(the )?honest limit, (theirs|mine|ours)",
     "record what was established and how to check it, not who agreed: 'established against the code'",
     ("terminology-usage", "doc-review-patterns")),
    # Mathematics and theoretical physics, via formal linguistics. It reads as
    # ordinary English and inverts: "falls out" gives a reader without the idiom
    # "falls out of the set", the opposite of the intent, and "turns on" reads as
    # "activates" in a document about enforcement. Opaque jargon announces
    # itself; this does not, which is why the register is barred wholesale
    # rather than one phrase at a time. Three instances were fixed separately in
    # one day before anything connected them.
    ("the derivational register, which reads as English and inverts",
     r"falls out of|\bfalls out\b|drops out of"
     r"|\bbuys\b"
     r"|turns on (whether|what|how)"
     r"|cashes out"
     r"|for free\b"
     r"|(reduces|collapses) (to|into)"
     r"|\bmodulo\b|on pain of"
     r"|(trivially|by construction)\b",
     "say the consequence plainly: follows from, depends on, gives, holds",
     ("terminology-usage",)),
    # A backwards-syntax clause: the noun described is what the clause's verb
    # acts on, so the noun comes first and its verb last. "Records a
    # category such as controlled marks stay for..." puts three words and an
    # aside between "records" and the verb that says what happens to them, and
    # with "that" dropped nothing signals a clause has started. Restoring the
    # "that" helps and still reads backwards, which is why it matches too: the
    # fix is subject first, "records marked by a category", not "records that a
    # category marks". The head nouns are this model's, and several of them are
    # verbs as well, which is how "Records a category" first parses.
    # A backwards-syntax clause, a name chosen over the linguistics term because
    # "object" already means too much in this corpus. Under the middle rule, a
    # clause whose subject is a noun phrase or a quantifier pronoun is rewritten,
    # and one whose subject is a personal pronoun ("the code it covers") is left
    # alone, since it reads fine.
    # The head nouns are this corpus's own, and they are what keeps the pattern
    # quiet: with any word as the head it floods on a conjunction followed by a
    # subject and verb, and with another project's nouns it catches nothing and
    # reports a clean corpus. A project adopting the pattern supplies its own
    # head nouns; the verb list, verbs that double as nouns, is English and
    # carries over. Singular heads count as well as plural ones.
    # A free relative headed by "whatever" is a shape neither pattern covers, on
    # purpose. "whatever its record carries" reads fine, as an indirect question
    # does, and a pattern keyed on "whatever" and a determiner fires on it and on
    # a defective one alike. The defect is a long subject between "whatever" and
    # its verb, such as a participle phrase, which only a reread catches.
    # "no longer" and "no more" are adverbs, not a determiner and its noun:
    # without the exclusion every "grants that no longer hold" fires. The
    # determiner stays required: relaxing it floods the output with a
    # conjunction followed by a subject and verb, as in "because the field
    # records".
    ("backwards-syntax clause: the noun comes first and its verb last",
     # The subject is a determiner and one or two words, the noun required.
     # With the noun
     # optional, "records the grant" matched with "grant" read as the verb, and
     # several of this model's nouns are verbs too. "which records a category
     # covers" is an indirect question, not a relative clause, and reads fine.
     # An adverb before the verb is allowed, since "the descriptions a platform's
     # data already carries" is the same shape. "how many values the field
     # holds" is an indirect question as well.
     r"(?<!which )(?<!many )\b(records?|grants?|categor(y|ies)|resources?|datasets?|fields?|principals?"
     r"|permissions?|roles?|columns?|capabilit(y|ies)|descriptions?|values?|accounts?|address(es)?|invitations?|rules?)"
     r" (that )?(no(?! longer| more)|a|an|the|its|their|every|each|this|one|any) ([a-z][a-z'-]* ){1,2}"
     r"((already|actually|still|also|never|no longer) )?"
     r"(hold|holds|reach|reaches|name|names|cover|covers|mark|marks|carry|carries|select|selects"
     r"|grant|grants|confer|confers|list|lists|serve|serves|require|requires|depend on|depends on)\b",
     "put the noun's own verb next to it: 'records marked by a category', 'grants held by the user'",
     ("terminology-usage", "doc-review-patterns", "prose-check: allow backwards-syntax")),
    # The same shape with a quantifier pronoun as the subject, which the check
    # above misses because it requires a determiner and a noun there: "the one
    # category nothing marks". Personal-pronoun subjects ("the grants they hold")
    # stay unmatched on purpose, under the middle rule.
    ("backwards-syntax clause with a quantifier pronoun as its subject",
     r"\b(records?|grants?|categor(y|ies)|resources?|datasets?|fields?|principals?|permissions?"
     r"|roles?|columns?|capabilit(y|ies)|descriptions?|values?|accounts?|address(es)?|invitations?|rules?)"
     r" (that )?(nothing|nobody|no one|none|everyone|everybody|everything|anyone|anybody|anything"
     r"|someone|somebody|something) ((already|actually|still|also|never) )?"
     r"(hold|holds|reach|reaches|name|names|cover|covers|mark|marks|carry|carries|select|selects"
     r"|grant|grants|confer|confers|list|lists|serve|serves|require|requires|depend on|depends on)\b",
     "put the noun's own verb next to it: 'records not marked by any category'",
     ("terminology-usage", "doc-review-patterns", "prose-check: allow backwards-syntax")),
    # "Option 1 of 4.1" matches and is the known false positive.
    ("a count with no noun after it",
     r"\b(one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|[0-9]+) of (the )?"
     r"(one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|[0-9]+)\b[ ]*"
     r"([.,;:]|(is|are|was|were|have|has|had|remain|stay|do|does|did)\b)",
     "name what is being counted, in the same clause",
     ("uac-flows-traceability", "sentences over")),
]

found = False
for name, pattern, note, excludes in CHECKS:
    hits = []
    for path in sys.argv[1:]:
        if any(x in path for x in excludes):
            continue
        raw = open(path).read()
        lines = raw.split("\n")
        flat = re.sub(r"\n(?!\s*\n)", " ", raw)
        # A quotation is not an instance: documenting a defect means quoting it,
        # while committing one almost never happens inside quotation marks. Blank
        # the span rather than skipping the file, so a rule's own file is still
        # scanned for real instances. Same width, or offsets stop mapping to raw.
        flat = re.sub(r'"[^"\n]*"',
                      lambda m: '"' + " " * (len(m.group(0)) - 2) + '"', flat)
        # backticks quote too, and a rules file quotes its own greps that way.
        # Safe here because every check in this block is prose; the identifier
        # checks are greps outside it and still see backtick contents.
        flat = re.sub(r"`[^`\n]*`",
                      lambda m: "`" + " " * (len(m.group(0)) - 2) + "`", flat)
        # Case-sensitivity has produced three silent misses in this file:
        # a sentence-initial "An earlier version", "Per the owner" and
        # "Confirmed by". Each pattern was fixed in place and the next one
        # repeated it, so the flag is set here once for all of them.
        for m in re.finditer(pattern, flat, re.IGNORECASE):
            # the substitution is length-preserving, so the offset indexes
            # the raw text too, where the newlines still are
            line = raw[: m.start()].count("\n") + 1
            # an exclusion names either a path or a phrase in the matched text,
            # and a wrapped match can start a line before its give-away word
            context = " ".join(lines[max(0, line - 1) : line + 1])
            if any(x in context for x in excludes):
                continue
            hits.append("%s:%d:%s" % (path, line, " ".join(m.group(0).split())))
    if hits:
        found = True
        print("\n== %s ==" % name)
        print("\n".join(hits))
        print("   -> %s" % note)
import os
with open(os.environ["PATTERN_COUNT_FILE"], "w") as fh:
    fh.write("%d" % len(CHECKS))
if found:
    sys.exit(3)
ENDPY
# Any exit but 0 or 3 means the block crashed, and a crashed block ran none of
# its patterns. Left unhandled, found stays 0 and the verdict prints a pass for
# checks that never happened.
rc=$?
if [ "$rc" -eq 3 ]; then found=1
elif [ "$rc" -ne 0 ]; then found=1; printf '\n== a pattern block exited %s, so its patterns did not run ==\n' "$rc"; fi

# The exclusion anchors on the quoted example, not on a line number. It was
# 'audit-events.md:5' and stopped matching the moment an edit above that line
# pushed the rule text to line 76, so the file stating the rule started failing
# it. An exclusion keyed to a position silently stops excluding; one keyed to
# content moves with the text it means.
report "mixed separators inside one identifier" \
  '`[a-z]+\.[a-z]+_[a-z]+`' \
  "metrics systems fold . into _, so two names collide. One word per segment" \
  'collides with one written'

# The field ambiguity cost Arranger a painful migration, so it is checked
# before it can start rather than after. Only `fieldName` and `fieldValue`
# are legitimate: an identifier ending in `field` names neither the key nor
# the value, and a reader has to guess which it holds.
#
# The pattern requires a prefix, so bare `field` passes. It stopped being
# ambiguous when it became a defined entity in the capability vocabulary,
# where `field.view` shows a field's value and nothing else it could mean.
# A term in heavy use is disambiguated by defining it or by banning it, and
# this one is now defined; the ban would have forced a worse entity name.
report "an identifier ending in field, naming neither key nor value" \
  '`[a-zA-Z_.]+[Ff]ield`' \
  "a key is a fieldName and the pair is a fieldValue; a bare field identifier is the ambiguity" \
  'an object holding the pair' 'names neither the key nor the value'

report "retired terms" \
  '\b([Rr]equester|[Cc]aller|[Aa]dopter|[Rr]esource key|[Dd]ata categor)' \
  "see terminology-usage.md for what each became" \
  'terminology-usage' 'AGENTS.md'

# Capability names retired by making read a capability group. A capability id
# spelled entity.read, or an action "read" or "aggregate" in a payload example
# or a type, is the old vocabulary: seeing a record is view, counting is count,
# and read travels nowhere. Bare `read` passes, since the group is a real name
# where roles are written, and so does a quoted word in prose, which the array
# and union context below excludes.
report "retired capability names" \
  '\b(record|field|revision|artifact|resource|grant|group)\.(read|aggregate)\b|(\[|, ?|\| |= )["'"'"'](read|aggregate)["'"'"']' \
  "read is a capability group and aggregate is the operation; the actions are count and view"

# Class M is about definitions, not argument leads, so only glossary entries
# are checked, and only the first sentence of each entry body. "rather than"
# is excluded deliberately: it appears in positive definitions far more often
# than in negations, so including it reports noise rather than defects.
python3 - "${FILES[@]}" <<'ENDPY'
import re, sys
hits = []
for f in (x for x in sys.argv[1:] if x.endswith('glossary.md')):
    lines = open(f).read().split('\n')
    for i, line in enumerate(lines[:-1]):
        if not re.match(r'^\*\*[A-Z`][^*]*\*\*(\s+_[^_]*_)?\s*$', line):
            continue
        first = re.split(r'(?<=[.!?])\s', lines[i + 1])[0]
        if re.match(r'^\s*(It |This |That )?(is |are )?(not|never|no longer)\b', first):
            hits.append("%s:%d:%s" % (f, i + 2, first[:100]))
if hits:
    print("\n== class M: a definition led by what it is not ==")
    print("\n".join(hits))
    print("   -> lead with what the term is; a collision note goes below it, labelled")
    sys.exit(3)
ENDPY
# Class M printed its findings and never set found, so the verdict could read
# "No matches." beneath them.
rc=$?
if [ "$rc" -eq 3 ]; then found=1
elif [ "$rc" -ne 0 ]; then found=1; printf '\n== the class M block exited %s, so it did not run ==\n' "$rc"; fi

echo
if [ "$found" -eq 0 ]; then verdict="No matches."; else verdict="SOMETHING WAS FOUND: scroll up, the findings print above this."; fi
counted=$(cat "$PATTERN_COUNT_FILE" 2>/dev/null)
patterns=$(( $(grep -c '^report "' "$0") + ${counted:-0} ))
# The verdict is the LAST line, and that is load-bearing. The disclaimer used
# to close the summary and its final clause was "the corpus is clean", so
# anything reading only the last line, `tail -1` or a hook showing a status,
# printed a pass while findings sat above it. That happened in the session
# that had just written the truncation failure into this header as the day's
# lesson. A verdict placed first protects the reader of the whole summary and
# nobody else; placed last it protects the one who truncates.
echo "A defect no pattern looks for is indistinguishable from its absence, so this"
echo "says what was searched, not that nothing is wrong. Counts locate candidates."
echo "Checked ${#FILES[@]} files against $patterns patterns. $verdict"
exit "$found"
