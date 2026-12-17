// Accounts: signing in (a password, or a code sent to your email), making an account, verifying an email, your
// account, a person's page with vouching, keys for agents, and approving a command line's sign-in.
import { useRef, useState, type FormEvent, type ReactNode } from 'react';
import { Avatar, AvatarFallback, AvatarImage } from '@/components/ui/avatar';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { FieldGroup } from '@/components/ui/field';
import { Input } from '@/components/ui/input';
import {
  A, Actions, ChecksBadge, DataTable, ErrorLine, FormField, H2, Muted, NeedSignIn, Notice, PageHeader, PersonAvatar, Redacted, StateBadge, Tag, WaitingBadge, ProposalTable, type ProposalRow } from '@/components/mosaic';
import { goBack, go, useApp, canWrite, type Me } from '@/app/state';
import { Loaded, usePage } from '@/app/load';
import { api, get } from '@/lib/api';
import { plural, when } from '@/lib/words';
import { cn } from '@/lib/utils';

const Code = ({ children, className }: { children: ReactNode; className?: string }) =>
  <code className={cn('bg-muted relative rounded px-[0.3rem] py-[0.2rem] font-mono text-[13px] [overflow-wrap:anywhere]', className)}>{children}</code>;
const Small = ({ className, ...p }: React.ComponentProps<'p'>) => <p className={cn('text-sm', className)} {...p} />;
const formData = (e: FormEvent<HTMLFormElement>) => Object.fromEntries(new FormData(e.currentTarget)) as Record<string, string>;

// A yes or no before something that can't be taken back, in place of the browser's confirm().
function useConfirm() {
  const [ask, setAsk] = useState<{ title: string; text: string; yes: string; danger?: boolean; done: (ok: boolean) => void } | null>(null);
  const confirm = (title: string, text: string, yes: string, danger?: boolean) => new Promise<boolean>((done) => setAsk({ title, text, yes, danger, done }));
  const close = (ok: boolean) => { ask?.done(ok); setAsk(null); };
  const dialog = <Dialog open={Boolean(ask)} onOpenChange={(o) => { if (!o) close(false); }}>
    <DialogContent showCloseButton={false}>
      <DialogHeader><DialogTitle>{ask?.title}</DialogTitle><DialogDescription>{ask?.text}</DialogDescription></DialogHeader>
      <DialogFooter>
        <Button variant="outline" onClick={() => close(false)}>Cancel</Button>
        <Button variant={ask?.danger ? 'destructive' : 'default'} onClick={() => close(true)}>{ask?.yes}</Button>
      </DialogFooter>
    </DialogContent>
  </Dialog>;
  return { confirm, dialog };
}

// ---- photos -------------------------------------------------------------------------------------------------------

function squarePhoto(file?: File): Promise<string> {
  return new Promise((ok, no) => {
    if (!file || !/^image\//.test(file.type)) return no(new Error('pick a picture: a JPEG, PNG or WebP'));
    const img = new Image();
    img.onload = () => {
      const c = document.createElement('canvas');
      c.width = c.height = 256;
      const side = Math.min(img.naturalWidth, img.naturalHeight);
      c.getContext('2d')!.drawImage(img, (img.naturalWidth - side) / 2, (img.naturalHeight - side) / 2, side, side, 0, 0, 256, 256);
      URL.revokeObjectURL(img.src);
      ok(c.toDataURL('image/jpeg', 0.85));
    };
    img.onerror = () => no(new Error('that picture can’t be read; try another'));
    img.src = URL.createObjectURL(file);
  });
}

/** The photo as it is, and a button to choose another; onPhoto gets the square picture, or a problem with it. */
function PhotoPicker({ current, onPhoto }: { current?: string; onPhoto: (url: string | null, problem?: string) => void }) {
  const [shown, setShown] = useState(current ?? '');
  const input = useRef<HTMLInputElement>(null);
  return <div className="flex items-center gap-4">
    <Avatar className="size-16">
      {shown ? <AvatarImage src={shown} alt="" /> : null}
      <AvatarFallback className="text-xl text-muted-foreground">+</AvatarFallback>
    </Avatar>
    <Button type="button" variant="outline" onClick={() => input.current?.click()}>Choose a photo</Button>
    <input ref={input} type="file" accept="image/*" hidden onChange={async (e) => {
      try { const url = await squarePhoto(e.target.files?.[0]); setShown(url); onPhoto(url); }
      catch (err: any) { onPhoto(null, err.message); }
    }} />
  </div>;
}

// ---- signing in ---------------------------------------------------------------------------------------------------

const CodeField = ({ focus }: { focus?: boolean }) => <FormField label="Code" hint="the 6 digits in the email" htmlFor="code">
  <Input id="code" type="text" name="code" inputMode="numeric" autoComplete="one-time-code" maxLength={7} required autoFocus={focus} />
</FormField>;

// Sign in with a username and password, or with a code sent to your email.
export function AuthPage({ kind, by }: { kind: string; by?: string | null }) {
  if (kind === 'signup') return <SignupPage />;
  return <>
    <PageHeader title="Sign in" lede="Signing in adds an account to this browser. You can switch between accounts from the top right." />
    {by === 'code' ? <SignInByCode /> : <SignInByPassword />}
    <Small className="mt-3">New here? <A href="#/signup">Make an account</A></Small>
  </>;
}

function SignInByPassword() {
  const { setMe } = useApp();
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const submit = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const d = formData(e);
    setBusy(true);
    try { setMe(await api<Me>('signin', d)); goBack(); }
    catch (x: any) { setErr(x.message); setBusy(false); }
  };
  return <>
    <form onSubmit={submit} className="max-w-md">
      <FieldGroup>
        <FormField label="Username" htmlFor="username"><Input id="username" type="text" name="username" autoComplete="username" required /></FormField>
        <FormField label="Password" htmlFor="password"><Input id="password" type="password" name="password" autoComplete="current-password" required /></FormField>
        <div><Button disabled={busy}>Sign in</Button></div>
        <ErrorLine message={err} />
      </FieldGroup>
    </form>
    <Small className="mt-6"><A href="#/signin?by=code">Sign in with a code sent to your email instead</A></Small>
  </>;
}

function SignInByCode() {
  const { setMe } = useApp();
  const [email, setEmail] = useState('');
  const [to, setTo] = useState<string | null>(null);
  const [emailErr, setEmailErr] = useState<string | null>(null);
  const [codeErr, setCodeErr] = useState<string | null>(null);
  const [sent, setSent] = useState(false);
  const ask = async (address: string) => { const r = await api<{ to: string }>('signin/code', { email: address }); setTo(r.to); };
  const askFirst = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const address = String(formData(e).email ?? '').trim();
    setEmail(address);
    try { await ask(address); }
    catch (x: any) { setEmailErr(x.message); }
  };
  const again = async () => {
    try { await ask(email); setCodeErr(null); setSent(true); }
    catch (x: any) { setCodeErr(x.message); }
  };
  const signIn = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    try { setMe(await api<Me>('signin', { email, code: formData(e).code })); goBack(); }
    catch (x: any) { setCodeErr(x.message); }
  };
  return <>
    {to === null
      ? <form onSubmit={askFirst} className="max-w-md">
        <FieldGroup>
          <FormField label="Email" hint="the one on your account" htmlFor="email"><Input id="email" type="email" name="email" autoComplete="email" required /></FormField>
          <div><Button>Email me a code</Button></div>
          <ErrorLine message={emailErr} />
        </FieldGroup>
      </form>
      : <form onSubmit={signIn} className="max-w-md">
        <FieldGroup>
          <p>If <b>{to}</b> is the email on a Mosaic account, a 6-digit code is on its way. Enter it here. It works for 15 minutes.</p>
          <CodeField focus />
          <div className="flex flex-wrap items-center gap-2">
            <Button>Sign in</Button>
            <Button type="button" variant="outline" onClick={again}>Send a new code</Button>
            {sent ? <span className="text-muted-foreground text-sm">Sent</span> : null}
          </div>
          <ErrorLine message={codeErr} />
        </FieldGroup>
      </form>}
    <Small className="mt-6"><A href="#/signin">Sign in with your password instead</A></Small>
  </>;
}

// ---- emailed codes ------------------------------------------------------------------------------------------------

type Profile = { first_name: string | null; last_name: string | null; email: string | null; email_verified: boolean | null; email_new: string | null; photo: boolean };

// The box that asks for the code that verifies your email, with a way to send another. pr is GET /api/account.
function VerifyBox({ pr, onDone }: { pr: Profile; onDone: () => void }) {
  const { me, reloadMe } = useApp();
  const [err, setErr] = useState<string | null>(null);
  const [sent, setSent] = useState<string | null>(null);
  const to = pr.email_new ?? pr.email;
  const why = pr.email_new ? `Your email stays ${pr.email ?? 'empty'} until you do.`
    : me.vouched ? 'Your vouch stands meanwhile.' : 'Until you do, nobody can vouch for you, so you can read but not propose.';
  const verify = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    try { await api('email/verify', { code: formData(e).code }); await reloadMe(); onDone(); }
    catch (x: any) { setErr(x.message); }
  };
  const resend = async () => {
    try { const r = await api<{ to: string }>('email/send', {}); setErr(null); setSent(`Sent to ${r.to}`); }
    catch (x: any) { setErr(x.message); }
  };
  return <Card className="my-4 max-w-xl">
    <CardHeader>
      <CardTitle>Verify your email</CardTitle>
      <CardDescription>Enter the 6-digit code we emailed to <b className="text-foreground">{to}</b>, or send a new one. {why}</CardDescription>
    </CardHeader>
    <CardContent>
      <form onSubmit={verify}>
        <FieldGroup>
          <CodeField />
          <div className="flex flex-wrap items-center gap-2">
            <Button>Verify</Button>
            <Button type="button" variant="outline" onClick={resend}>Send a new code</Button>
            {sent ? <span className="text-muted-foreground text-sm">{sent}</span> : null}
          </div>
          <ErrorLine message={err} />
        </FieldGroup>
      </form>
    </CardContent>
  </Card>;
}

// Right after making an account: the code that verifies the email.
export function VerifyPage() {
  const { me } = useApp();
  const state = usePage(() => (me.current ? get<Profile>('account') : Promise.resolve(null)), [me.current?.id]);
  if (!me.current) return <><PageHeader title="Verify your email" /><NeedSignIn /></>;
  return <Loaded state={state}>{(pr) => {
    if (!pr) return null;
    if (pr.email_verified !== false && !pr.email_new) return <>
      <PageHeader title="Verify your email" />
      <p>{pr.email ? 'Your email is verified.' : 'This account has no email to verify.'}</p>
      <p className="mt-3"><A href={sessionStorage.getItem('mosaic.back') || '#/'}>Go on</A></p>
    </>;
    return <>
      <PageHeader title="Check your email" />
      <VerifyBox pr={pr} onDone={goBack} />
      <Small>Wrong address? Change it on <A href="#/account">your account page</A>.</Small>
    </>;
  }}</Loaded>;
}

function SignupPage() {
  const { setMe } = useApp();
  const [photo, setPhoto] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const submit = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (!photo) return setErr('add a profile photo of yourself');
    const d = formData(e);
    setBusy(true);
    try { setMe(await api<Me>('signup', { ...d, photo })); go('#/verify'); }
    catch (x: any) { setErr(x.message); setBusy(false); }
  };
  return <>
    <PageHeader title="Make an account" lede="Register with your real first and last name and a photo of yourself: they show with everything you propose. Your email is never shown to anyone else; we send it a code to check it is yours. To propose, you then need a vouch from someone already vouched." />
    <form onSubmit={submit} className="max-w-xl">
      <FieldGroup>
        <div className="grid gap-4 sm:grid-cols-2">
          <FormField label="First name" htmlFor="first_name"><Input id="first_name" type="text" name="first_name" autoComplete="given-name" required maxLength={60} /></FormField>
          <FormField label="Last name" htmlFor="last_name"><Input id="last_name" type="text" name="last_name" autoComplete="family-name" required maxLength={60} /></FormField>
        </div>
        <FormField label="Profile photo" hint="a clear photo of you">
          <PhotoPicker onPhoto={(url, problem) => { setPhoto(url); setErr(problem ?? null); }} />
        </FormField>
        <FormField label="Email" hint="never shown to anyone else" htmlFor="email"><Input id="email" type="email" name="email" autoComplete="email" required /></FormField>
        <FormField label="Username" hint="2 to 30 lowercase letters, digits or _" htmlFor="username"><Input id="username" type="text" name="username" autoComplete="username" required /></FormField>
        <FormField label="Password" hint="at least 8 characters" htmlFor="password"><Input id="password" type="password" name="password" autoComplete="new-password" required minLength={8} /></FormField>
        <div><Button disabled={busy}>Make the account</Button></div>
        <ErrorLine message={err} />
      </FieldGroup>
    </form>
    <Small className="mt-6">Have one? <A href="#/signin">Sign in</A></Small>
  </>;
}

// ---- your account -------------------------------------------------------------------------------------------------

const installLine = (origin: string) => <>Agents should use the command line, not keys: <Code>curl -fsSL {origin}/install | sh</Code>, then <Code>mosaic login</Code>.</>;

export function AccountPage() {
  const { me } = useApp();
  const [note, setNote] = useState<string | undefined>();
  // Each load gets a stamp, so a fresh load (a new email's code box, another account) draws the form again.
  const state = usePage(() => (me.current ? get<Profile>('account').then((pr) => ({ pr, at: Date.now() })) : Promise.resolve(null)), [me.current?.id]);
  if (!me.current) return <><PageHeader title="Your account" /><NeedSignIn /></>;
  const cur = me.current;
  const again = (n?: string) => { setNote(n); state.reload(); };
  return <Loaded state={state}>{(d) => {
    if (!d) return null;
    const { pr, at } = d;
    return <>
      <PageHeader title="Your account" lede={<>@{cur.username}{cur.admin ? ' · admin' : ''}. Your name and photo show with everything you do. Your email is only ever shown to you. <A href={`#/people/${cur.id}`}>Your public page</A></>} />
      {pr.email_verified === false || pr.email_new ? <VerifyBox key={`v${at}`} pr={pr} onDone={() => again()} /> : null}
      {note ? <p className="text-destructive text-sm my-3">{note}</p> : null}
      <AccountForm key={at} pr={pr} at={at} onCodeSent={again} />
      <p className="mt-6 flex flex-wrap items-baseline gap-x-2 gap-y-1"><A href="#/keys">Keys for agents</A> <span className="text-muted-foreground text-sm">{installLine(location.origin)}</span></p>
    </>;
  }}</Loaded>;
}

function AccountForm({ pr, at, onCodeSent }: { pr: Profile; at: number; onCodeSent: (note?: string) => void }) {
  const { me, reloadMe } = useApp();
  const [photo, setPhoto] = useState<string | undefined>();
  const [err, setErr] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const [busy, setBusy] = useState(false);
  const base = useRef<Profile>(pr);
  const id = me.current!.id;
  const submit = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const d = formData(e);
    const body: Record<string, string> = {};
    for (const k of ['first_name', 'last_name', 'email'] as const) if ((d[k] ?? '') !== (base.current[k] ?? '')) body[k] = d[k]!;
    if (photo) body.photo = photo;
    setBusy(true); setSaved(false);
    try {
      const r = await api<Profile & { code_sent?: boolean; code_error?: string }>('account', body);
      await reloadMe();
      // A new email: draw the page again with the box for its code.
      if ('code_sent' in r) return onCodeSent(r.code_error ? `Saved, but the code couldn’t be sent: ${r.code_error}` : undefined);
      base.current = r;
      setErr(null); setSaved(true);
    } catch (x: any) { setErr(x.message); }
    finally { setBusy(false); }
  };
  const emailHint = `never shown to anyone else; ${pr.email_new ? `waiting for the code sent to ${pr.email_new}` : pr.email_verified ? 'verified' : pr.email ? 'not verified yet' : 'a new one gets a code to check it'}`;
  return <form onSubmit={submit} className="max-w-xl">
    <FieldGroup>
      <FormField label="Profile photo">
        <PhotoPicker current={pr.photo ? `/api/photo/${id}?t=${at}` : ''} onPhoto={(url, problem) => { setPhoto(url ?? undefined); if (problem) setErr(problem); }} />
      </FormField>
      <div className="grid gap-4 sm:grid-cols-2">
        <FormField label="First name" htmlFor="first_name"><Input id="first_name" type="text" name="first_name" defaultValue={pr.first_name ?? ''} maxLength={60} required={Boolean(pr.first_name)} /></FormField>
        <FormField label="Last name" htmlFor="last_name"><Input id="last_name" type="text" name="last_name" defaultValue={pr.last_name ?? ''} maxLength={60} required={Boolean(pr.last_name)} /></FormField>
      </div>
      <FormField label={<span>Email <span className="text-muted-foreground font-normal">{emailHint}</span></span>} htmlFor="email"><Input id="email" type="email" name="email" autoComplete="email" defaultValue={pr.email ?? ''} required={Boolean(pr.email)} /></FormField>
      <div className="flex items-center gap-3"><Button disabled={busy}>Save</Button>{saved ? <span className="text-muted-foreground text-sm">Saved</span> : null}</div>
      <ErrorLine message={err} />
    </FieldGroup>
  </form>;
}

// ---- a person's page ----------------------------------------------------------------------------------------------

type Person = { id: string; username: string; name: string; admin: boolean; photo: boolean; email_verified: boolean | null; vouched: boolean; vouched_by: { id: string; name: string }[] };


export function PersonPage({ id }: { id: string }) {
  const state = usePage(() => Promise.all([get<Person>(`person/${encodeURIComponent(id)}`), get<ProposalRow[]>(`proposals?person=${encodeURIComponent(id)}`)]), [id]);
  return <Loaded state={state}>{([p, props]) => <PersonView p={p} props={props} reload={state.reload} />}</Loaded>;
}

function PersonView({ p, props, reload }: { p: Person; props: ProposalRow[]; reload: () => void }) {
  const { me } = useApp();
  const { confirm, dialog } = useConfirm();
  const [err, setErr] = useState<string | null>(null);
  const self = me.current?.id === p.id;
  const canVouch = canWrite(me) && !self && p.email_verified !== false && !p.vouched_by.some((x) => x.id === me.current!.id);
  const canRevoke = Boolean(me.current?.admin) && p.vouched_by.length > 0;
  const act = async (path: string) => { try { await api(path, {}); setErr(null); reload(); } catch (x: any) { setErr(x.message); } };
  const vouch = async () => { if (await confirm(`Vouch for ${p.name}?`, 'Vouch only for people you know are who they say.', 'Vouch')) act(`vouch/${p.id}`); };
  const revoke = async () => { if (await confirm(`Take back every vouch for ${p.name}?`, 'Anyone vouched only through them loses their vouch too.', 'Take back', true)) act(`vouch/${p.id}/revoke`); };
  const by = p.vouched_by.map((x, i) => <span key={x.id}>{i ? ', ' : ''}<A href={`#/people/${x.id}`}>{x.name}</A></span>);
  return <>
    <div className="mb-4 flex items-center gap-4">
      <PersonAvatar person={p.photo ? p.id : null} name={p.name} size={64} />
      <div className="min-w-0">
        <h1 className="text-2xl font-semibold tracking-tight [overflow-wrap:anywhere]">{p.name}</h1>
        <div className="text-muted-foreground text-sm">@{p.username}{p.admin ? ' · admin' : ''}</div>
      </div>
    </div>
    <p>{p.admin ? 'An admin account, vouched from the start.' : by.length ? <>Vouched by {by}.</> : 'Not vouched yet.'}</p>
    {p.email_verified === false ? <Muted className="mt-2 text-base">Hasn’t verified their email yet{p.vouched ? '' : ', so nobody can vouch for them until they do'}.</Muted> : null}
    {self && p.email_verified === false
      ? <Notice>Verify your email: enter the code we sent you on <A href="#/account">your account page</A>.{p.vouched ? '' : ' Then share this page with someone who knows you, for a vouch.'}</Notice>
      : self && !p.vouched ? <Notice>To propose, suggest or comment you need a vouch from someone already vouched. Share this page with someone who knows you: <Code>{location.href}</Code></Notice> : null}
    {canVouch || canRevoke ? <Actions>
      {canVouch ? <Button onClick={vouch}>Vouch for {p.name}</Button> : null}
      {canRevoke ? <Button variant="destructive" onClick={revoke}>Take back vouches for {p.name}</Button> : null}
    </Actions> : null}
    <ErrorLine message={err} />
    <H2>Proposals</H2>
    <ProposalTable list={props} none={`${p.name} has no proposals yet.`} />
    {dialog}
  </>;
}

// ---- keys for agents ----------------------------------------------------------------------------------------------

type Key = { id: string; label: string; created_at: string; used_at: string | null; revoked_at: string | null };

export function KeysPage() {
  const { me } = useApp();
  const state = usePage(() => (me.current ? get<Key[]>('keys') : Promise.resolve(null)), [me.current?.id]);
  if (!me.current) return <><PageHeader title="Keys for agents" /><NeedSignIn /></>;
  return <Loaded state={state}>{(keys) => keys ? <KeysView keys={keys} reload={state.reload} /> : null}</Loaded>;
}

function KeysView({ keys, reload }: { keys: Key[]; reload: () => void }) {
  const { me } = useApp();
  const { confirm, dialog } = useConfirm();
  const [made, setMade] = useState<{ label: string; key: string } | null>(null);
  const [copied, setCopied] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const make = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const f = e.currentTarget;
    const label = formData(e).label;
    setBusy(true);
    try { const k = await api('keys', { label }); setMade(k); setCopied(false); setErr(null); f.reset(); reload(); }
    catch (x: any) { setErr(x.message); }
    finally { setBusy(false); }
  };
  const revoke = async (id: string) => {
    if (!(await confirm('Revoke this key?', 'Anything using it stops working.', 'Revoke', true))) return;
    try { await api(`keys/${id}/revoke`, {}); setMade(null); setErr(null); reload(); }
    catch (x: any) { setErr(x.message); }
  };
  return <>
    <PageHeader title="Keys for agents" lede={`A key lets a program or an AI agent act as ${me.current!.name}: it can propose, suggest and comment if you are vouched, and everything it does shows under your name. It can't change your account, make keys or vouch. Revoke one and it stops working at once.`} />
    <Small>{installLine(location.origin)}</Small>
    <form onSubmit={make} className="mt-6 max-w-md">
      <FieldGroup>
        <FormField label="Name the key" hint="so you know which agent uses it" htmlFor="label"><Input id="label" type="text" name="label" maxLength={60} placeholder="My research agent" required /></FormField>
        <div><Button disabled={busy}>Make a key</Button></div>
        <ErrorLine message={err} />
      </FieldGroup>
    </form>
    {made ? <Notice tone="good" title={`Your new key: ${made.label}`} className="mt-6">
      <p className="text-sm">Copy it now. It is shown only this once; Mosaic keeps only a fingerprint of it.</p>
      <p className="my-3"><Code className="select-all">{made.key}</Code></p>
      <Button variant="outline" size="sm" onClick={() => navigator.clipboard?.writeText(made.key).then(() => setCopied(true))}>{copied ? 'Copied' : 'Copy'}</Button>
    </Notice> : null}
    <H2>Your keys</H2>
    {keys.length ? <DataTable rows={keys} columns={[
      { head: 'Name', cell: (k) => k.label },
      { head: 'Made', cell: (k) => when(k.created_at) },
      { head: 'Last used', cell: (k) => k.used_at ? when(k.used_at) : <span className="text-muted-foreground">never</span> },
      { head: '', className: 'text-right', cell: (k) => k.revoked_at ? <span className="text-muted-foreground text-sm">revoked {when(k.revoked_at)}</span> : <Button variant="outline" size="sm" onClick={() => revoke(k.id)}>Revoke</Button> },
    ]} /> : <Muted className="text-base">No keys yet.</Muted>}
    <H2>How an agent uses one</H2>
    <Muted>Send it in a header on every request: <Code>Authorization: Bearer mk_...</Code>. The same requests the page makes work, for example <Code>POST /api/proposals</Code> with <Code>{'{"message", "changes"}'}</Code>.</Muted>
    {dialog}
  </>;
}

// ---- signing in the command line ----------------------------------------------------------------------------------

// `mosaic login` sends people here with its code. They sign in, check the code matches, and approve or deny.
export function CliPage({ code }: { code: string }) {
  const { me } = useApp();
  const state = usePage(() => (me.current ? get<{ code: string; client: string; state: string }>(`cli/${encodeURIComponent(code)}`) : Promise.resolve(null)), [code, me.current?.id]);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const title = <PageHeader title="Sign in the command line" />;
  if (!me.current) return <>
    {title}
    <Muted className="text-base">Sign in to Mosaic first, then approve the code <b className="text-foreground">{code.toUpperCase()}</b>.</Muted>
    <Actions><Button asChild><a href="#/signin">Sign in</a></Button> <A href="#/signup">Make an account</A></Actions>
  </>;
  const cur = me.current;
  return <Loaded state={state}>{(r) => {
    if (!r) return null;
    const done: Record<string, ReactNode> = {
      approved: 'Approved. Go back to the command line: it is signed in now.',
      used: <>Done. The command line is signed in. Its key is under <A href="#/keys">Keys for agents</A>, where you can revoke it.</>,
      denied: 'Denied. The command line was not signed in.',
      expired: <>This code expired. Run <Code>mosaic login</Code> again for a new one.</>,
    };
    if (done[r.state]) return <>{title}<p>{done[r.state]}</p></>;
    const decide = async (what: 'approve' | 'deny') => {
      setBusy(true);
      try { await api(`cli/${encodeURIComponent(r.code)}/${what}`, {}); setErr(null); state.reload(); }
      catch (x: any) { setErr(x.message); }
      finally { setBusy(false); }
    };
    return <>
      <PageHeader title={`Let a command line act as ${cur.name}?`} />
      <p>Code <b className="font-mono">{r.code}</b> from <b>{r.client}</b>.</p>
      <Muted className="mt-3 text-base">Approve only if you just ran <Code>mosaic login</Code> and it shows this same code. It gets a key that acts as you: it can propose, suggest and comment{me.vouched ? '' : ' once you are vouched'}, and everything it does shows under your name. The key is listed under <A href="#/keys">Keys for agents</A>, where you can revoke it.{me.accounts.length > 1 ? ' To approve as another account, switch accounts at the top right.' : ''}</Muted>
      <Actions><Button disabled={busy} onClick={() => decide('approve')}>Approve</Button><Button variant="outline" disabled={busy} onClick={() => decide('deny')}>Deny</Button></Actions>
      <ErrorLine message={err} />
    </>;
  }}</Loaded>;
}
