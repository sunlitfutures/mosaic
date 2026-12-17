// Proposing, suggesting and commenting need an account that someone already vouched for: what to do first.
import { useApp } from '@/app/state';
import { A } from './text';
import { Notice } from './notice';

export function NeedSignIn() {
  const { me } = useApp();
  if (me.unknown) return <Notice>Mosaic can’t be reached right now, so it can’t tell whether you’re signed in. This page tries again by itself.</Notice>;
  if (me.current && me.email_verified === false && !me.vouched) return <Notice>To propose, suggest or comment, first <A href="#/account">verify your email</A> with the code we sent you. Then you need a vouch from someone already vouched.</Notice>;
  if (me.current) return <Notice>To propose, suggest or comment you need a vouch from someone already vouched. Share <A href={`#/people/${me.current.id}`}>your page</A> with someone who knows you.</Notice>;
  return <Notice>To propose, suggest or comment, <A href="#/signin">sign in</A> or <A href="#/signup">make an account</A>.</Notice>;
}
