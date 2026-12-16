import { rankPowerShellLanguage } from './powershell-language.js';
import { findPowerShellPair } from './powershell-reference.js';
import type { SectionHit, VaultModel } from './types.js';

export type SectionResolution = {
  status: 'ranked' | 'exact' | 'clarify' | 'source-missing' | 'not-documented' | 'reference-incomplete' | 'no-match';
  hits: SectionHit[];
  message?: string;
};

type Intent = { pair: string } | { clarify: string };
const remoteEnd = '(?:(?:a|the|another|my|your|that) )?(?:remote\\b|other (?:machine|computer|session)\\b|pssession\\b)';
const explicitSource = new RegExp('\\b(?:from|out of) ' + remoteEnd);
const explicitDestination = new RegExp('\\b(?:(?:in)?to|onto) ' + remoteEnd);

/** Bind opposing operations before lexical ranking. Bindings are checked against the loaded source, never assumed. */
function constrainedIntent(input: string): Intent | undefined {
  const text = input.toLowerCase().replace(/[’‘]/g, "'");
  const affirmative = text.split(/,\s*(?:but\s+)?not\s+|\brather than\b|\binstead of\b/, 1)[0];
  const fixed = (pair: string): Intent => ({ pair });

  const commandForAction = (source: string): string | undefined => {
    if (/\b(?:rename|renaming|renamed|change (?:the |an? )?(?:item(?:'s)? )?name)\b/.test(source)) return 'Rename-Item';
    if (/\b(?:delete|deletion|remove|removing|erase)\b/.test(source)) return 'Remove-Item';
    if (/\b(?:move|moving|moved|relocate|relocating|relocated)\b/.test(source)) return 'Move-Item';
    if (/\b(?:copy|copies|copying|copied)\b/.test(source)) return 'Copy-Item';
    return undefined;
  };
  const action = commandForAction(affirmative);
  if (/\b(?:preview|dry.run|simulate|would happen|without (?:actually )?(?:changing|running|applying|deleting|moving))\b/.test(affirmative)) {
    if (action) return fixed(action + ' -WhatIf');
    return { clarify: 'What operation do you want to preview without making changes?' };
  }
  if (action && /\b(?:approve|confirm|confirmation|prompt|ask me)\b/.test(affirmative)
    && /\b(?:before|first|permission)\b/.test(affirmative)) return fixed(action + ' -Confirm');
  if (action && /\b(?:emit|return|pass|output)\b.{0,48}\b(?:result|resulting|object|item|pipeline)\b/.test(affirmative))
    return fixed(action + ' -PassThru');

  if (/\b(?:final|last|end of)\b/.test(affirmative) && /\blines?\b/.test(affirmative) &&
    /\b(?:file|read|show|display|print|get-content)\b/.test(affirmative)) return fixed('Get-Content -Tail');
  if (/\b(?:pattern|matching|matches?|search)\b/.test(affirmative)) {
    if (/\b(?:lines?|text|pattern)\b/.test(affirmative) &&
      /\b(?:do(?:es)? not|doesn't|don't|fail(?:s)? to|non[- ]matching|exclude)\b.{0,32}\b(?:satisfy|matches?|match|pattern|matching)\b/.test(affirmative))
      return fixed('Select-String -NotMatch');
    if (/\b(?:whether|if|boolean|true or false|yes or no|exists?)\b/.test(affirmative)
      && /\b(?:search|text|pattern|select-string)\b/.test(affirmative)) return fixed('Select-String -Quiet');
  }

  if (/\b(?:copy|transferr?ing|transfer|bring|send|pull|push|upload|download|fetch|deploy|receive)\b/.test(affirmative)
      && /\b(?:session|pssession|remote)\b/.test(affirmative)) {
    let source = explicitSource.test(affirmative);
    let destination = explicitDestination.test(affirmative);
    if (!source && !destination) {
      source = /\b(?:download|pull|receive)\b|\bremote\b.{0,60}\b(?:back to |onto |to )(?:this|my|the local|local)\b/.test(affirmative);
      destination = /\b(?:upload|push|send)\b/.test(affirmative);
    }
    if (source !== destination) return fixed(source ? 'Copy-Item -FromSession' : 'Copy-Item -ToSession');
    return { clarify: 'Are you copying from the remote session to this machine, or from this machine to the remote session?' };
  }

  if (/\b(?:table|tabular|columns?|format-table)\b/.test(text) && /\b(?:headers?|headings?|labels?|titles?|names?)\b/.test(text)) {
    if (/\b(?:without|omit|hide|suppress|skip|drop|remove|no|don't (?:show|display|include))\b.{0,55}\b(?:headers?|headings?|labels?|titles?|names?)\b/.test(affirmative)
      || /\b(?:headers?|headings?|labels?|titles?|names?)\b.{0,24}\b(?:hidden|omitted|suppressed|off)\b/.test(affirmative)) {
      return fixed('Format-Table -HideTableHeaders');
    }
  }

  const values = /\b(?:list|set|allowed|supplied|collection|array|acceptable|choices|values)\b/;
  if (/\b(?:collection|array|list)[ -](?:valued )?(?:property|field)\b/.test(affirmative)
      && /\b(?:contains?|elements?|members?|equal|has)\b/.test(affirmative)) {
    const negative = /\b(?:no|none|not|without|doesn't|absent|exclude)\b/.test(affirmative);
    return fixed(negative ? 'Where-Object -NotContains' : 'Where-Object -Contains');
  }
  if (values.test(affirmative) && /\b(?:property|field|attribute|where-object)\b/.test(affirmative)
      && /\b(?:matches?|belong\w*|appear\w*|found|among|member\w*|occurs?|(?:not )?in\b|present)\b/.test(affirmative)) {
    if (/\b(?:none|neither|excluding|exclude|reject|not|doesn't|outside|absent|no (?:match|membership))\b/.test(affirmative)) return fixed('Where-Object -NotIn');
    return fixed('Where-Object -In');
  }

  if (/^(?:(?:named |alternate |alternative |windows |file |data )*streams?)\??$/.test(text.trim()))
    return { clarify: 'Do you want to inspect an alternate data stream, read its contents, or remove it?' };
  if (/\b(?:keep|prevent|stop) (?:it|this|that) from (?:changing|modifying)\b/.test(text))
    return { clarify: 'What command or operation do you want to prevent from making changes?' };
  if (/^(?:make (?:the )?)?(?:file )?search exact\??$/.test(text.trim()))
    return { clarify: 'Should the search match case, treat a filename literally, or turn off regular expressions?' };
  return undefined;
}

export function resolvePowerShellSection(model: VaultModel, query: string, limit: number): SectionResolution {
  const explicit = findPowerShellPair(model, query);
  const flags = [...new Set(query.match(/(?:^|[\s`])-[a-z][a-z0-9]*(?=$|[\s`?,.!;])/gi)?.map(flag => flag.trim().toLowerCase()) ?? [])];
  if (explicit.kind === 'not-a-pair' && flags.length > 1) return {
    status: 'clarify', hits: [], message: 'This asks about multiple switches. Ask about one command and switch at a time to verify support separately.',
  };
  const intent = explicit.kind === 'not-a-pair' ? constrainedIntent(query) : undefined;
  if (intent && 'clarify' in intent) return { status: 'clarify', hits: [], message: intent.clarify };
  if (intent && 'pair' in intent) {
    const mentions = new Set(query.toLowerCase().match(/\b[a-z]+-[a-z][a-z0-9]*\b/g) ?? []);
    const named = model.notes.find(note => note.title.includes('-') && mentions.has(note.title.toLowerCase()));
    if (named && named.title.toLowerCase() !== intent.pair.split(' ')[0].toLowerCase())
      return { status: 'clarify', hits: [], message: 'The named command and requested operation disagree. Which should the reference follow?' };
  }
  const resolved = intent && 'pair' in intent ? findPowerShellPair(model, intent.pair) : explicit;
  switch (resolved.kind) {
    case 'match': return intent
      ? { status: 'ranked', hits: [resolved.hit], message: 'This heading is a candidate inferred from your wording. Verify it matches the requested operation.' }
      : { status: 'exact', hits: [resolved.hit] };
    case 'not-in-corpus': return { status: 'source-missing', hits: [], message: 'The relevant cmdlet reference was not found in this vault.' };
    case 'parameter-not-documented': return { status: 'not-documented', hits: [], message: 'The parameter was not found in this cmdlet reference. This is not a claim about other versions or providers.' };
    case 'incomplete-reference': return { status: 'reference-incomplete', hits: [], message: 'The matching reference is incomplete or ambiguous.' };
    case 'not-a-pair': {
      const hits = rankPowerShellLanguage(model, query, limit);
      return hits.length ? { status: 'ranked', hits } : { status: 'no-match', hits, message: 'No section had enough evidence. Specify the command or the action and object.' };
    }
  }
}
