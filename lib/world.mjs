// The company around the meetings: staff directory, CRM, hiring system (ATS).
// identify() is the rule that turns "a name and maybe an email" into a known person.
import fs from 'node:fs';
import path from 'node:path';

export const ROOT = path.resolve(import.meta.dirname, '..');
export const readJson = (p) => JSON.parse(fs.readFileSync(path.join(ROOT, p), 'utf8'));

const E = readJson('data/world/employees.json');
const CRM = readJson('data/world/crm.json');
const ATS = readJson('data/world/ats.json');

export const company = { name: E.company, domain: E.domain, allHands: E.allHandsInvite };
export const employees = E.employees;
export const empById = Object.fromEntries(employees.map((e) => [e.id, e]));
export const accounts = CRM.accounts;
export const accountById = Object.fromEntries(accounts.map((a) => [a.id, a]));
export const requisitions = ATS.requisitions;
export const reqById = Object.fromEntries(requisitions.map((r) => [r.id, r]));
export const candidates = ATS.candidates;
export const CUSTOMER_TEAMS = ['sales', 'cs'];
export const TEAM_LABEL = { sales: 'Sales', cs: 'Customer Success', leadership: 'Leadership', finance: 'Finance', engineering: 'Engineering', people: 'People', product: 'Product' };

const lc = (s) => (s || '').trim().toLowerCase();
const an = (w) => (/^[aeiou]/i.test(w) ? `an ${w}` : `a ${w}`);

const empByEmail = new Map(employees.map((e) => [lc(e.email), e]));
const empByName = new Map(employees.map((e) => [lc(e.name), e]));
const contactByEmail = new Map();
const contactByName = new Map();
const accountByDomain = new Map();
for (const a of accounts) {
  for (const d of a.domains) accountByDomain.set(lc(d), a);
  for (const c of a.contacts) {
    contactByEmail.set(lc(c.email), { a, c });
    contactByName.set(lc(c.name), { a, c });
  }
}
const candByEmail = new Map();
const candByName = new Map(candidates.map((c) => [lc(c.name), c]));
for (const c of candidates) for (const e of c.emails) candByEmail.set(lc(e), c);

const employee = (e, how) => ({ type: 'employee', key: `emp:${e.id}`, id: e.id, name: e.name, email: e.email, org: company.name, role: e.title, how });
const contact = ({ a, c }, how) => ({ type: 'contact', key: `crm:${lc(c.email)}`, id: lc(c.email), name: c.name, email: c.email, org: a.name, account: a.id, role: c.title, how });
const candidate = (c, how) => ({ type: 'candidate', key: `ats:${c.id}`, id: c.id, name: c.name, email: c.emails[0], org: 'Candidate', requisition: c.requisition, role: `Candidate, ${reqById[c.requisition].title}`, how });

// Order matters: email beats name, staff beats CRM/ATS. Nothing here guesses.
export function identify({ name, email }) {
  const e = lc(email);
  const n = lc(name);
  if (e) {
    if (empByEmail.has(e)) return employee(empByEmail.get(e), 'Email is in the staff directory');
    if (e === lc(company.allHands)) return { type: 'group', key: 'group:all', name: 'Everyone', email, org: company.name, how: 'Company-wide invite list' };
    if (candByEmail.has(e)) return candidate(candByEmail.get(e), 'Email belongs to a candidate in the hiring system (ATS)');
    const domain = e.split('@')[1];
    // A candidate may join from a work email at one of our customers. The stricter reading wins: candidate, not customer.
    const atCustomer = contactByEmail.get(e)?.a || accountByDomain.get(domain);
    if (atCustomer && candByName.has(n)) return candidate(candByName.get(n), `Email is at ${atCustomer.name}, but the name matches a candidate in the ATS, so the stricter reading wins`);
    if (contactByEmail.has(e)) { const x = contactByEmail.get(e); return contact(x, `Email is ${an(x.a.name)} contact in the CRM`); }
    if (accountByDomain.has(domain)) {
      const a = accountByDomain.get(domain);
      return { type: 'account', key: `acc:${e}`, id: e, name: name || e, email, org: a.name, account: a.id, role: null, how: `Email domain ${domain} belongs to ${a.name} in the CRM` };
    }
  }
  if (n) {
    if (empByName.has(n)) return employee(empByName.get(n), 'Name matches the staff directory');
    if (candByName.has(n)) return candidate(candByName.get(n), 'Name matches a candidate in the ATS');
    if (contactByName.has(n)) { const x = contactByName.get(n); return contact(x, `Name matches ${an(x.a.name)} contact in the CRM`); }
  }
  let how;
  if (/^speaker \d+$/i.test(name || '')) how = 'Not identified: the recorder gave no name';
  else if (/^\+?[\d\s()-]{7,}$/.test(name || '')) how = 'Not identified: a phone number, no email';
  else if (/iphone|android|ipad|galaxy|pixel/i.test(name || '')) how = 'Not identified: a device name, no email';
  else if (/^guest$/i.test(name || '')) how = 'Not identified: joined as a guest, no email';
  else if (e) how = 'Not identified: email not in the staff directory, CRM or ATS';
  else how = 'Not identified: name not in the staff directory, CRM or ATS';
  const internal = e.endsWith(`@${company.domain}`);
  return { type: 'unknown', key: null, id: null, name: name || email || 'Unknown', email: email || null, org: internal ? company.name : null, role: null, internal, how };
}

// Account names as people say them, for "mentions" (search only, never access).
export const ACCOUNT_PATTERNS = {
  acme: /\bacme\b/i,
  kestrel: /\bkestrel\b/i,
  novatek: /\bnovatek\b/i,
  harbor: /\bharbor\s*(&|and)\s*pine\b/i,
};
