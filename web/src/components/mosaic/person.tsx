// A person's photo, or their initials when they have none.
import { Avatar, AvatarFallback, AvatarImage } from '@/components/ui/avatar';
import { initials } from '@/lib/words';
import { cn } from '@/lib/utils';

export function PersonAvatar({ person, name, size = 24, src, className }: { person?: string | null; name?: string; size?: number; src?: string; className?: string }) {
  return <Avatar className={cn('align-middle', className)} style={{ width: size, height: size }}>
    {src ? <AvatarImage src={src} alt="" /> : person ? <AvatarImage src={`/api/photo/${person}`} alt="" loading="lazy" /> : null}
    <AvatarFallback style={{ fontSize: Math.round(size * 0.42) }}>{initials(name)}</AvatarFallback>
  </Avatar>;
}
/** A person's name with their photo, linked to their page. */
export function Person({ id, name, size = 20 }: { id?: string | null; name: string; size?: number }) {
  const inner = <span className="inline-flex items-center gap-1.5 align-middle"><PersonAvatar person={id} name={name} size={size} />{name}</span>;
  return id ? <a className="font-medium text-primary underline-offset-4 hover:underline" href={`#/people/${id}`}>{inner}</a> : inner;
}
