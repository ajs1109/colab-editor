import { UserAvatar } from '@/components/Avatar';
import { type Person, type PersonHere, colorForUser } from '@/lib/collab';

const MAX_SHOWN = 5;

interface PeopleHereProps {
  people: PersonHere[];
  /** Names and pictures from the database. */
  known: Map<string, Person>;
  myId?: string;
  connected: boolean;
}

/** Who has the file open. The ring has the colour of the person's cursor. */
export function PeopleHere({ people, known, myId, connected }: PeopleHereProps) {
  if (!connected) return null;
  // Signed-out visitors aren't listed, not even to themselves.
  const shown = people.filter(({ id }) => id === myId || known.has(id));
  const count = Math.max(shown.length, 1);
  return (
    <div className="flex items-center gap-2">
      <ul className="flex list-none -space-x-1.5" aria-label="People in this file">
        {shown.slice(0, MAX_SHOWN).map(({ id, isEditor }) => {
          const person = known.get(id);
          const name = person?.name ?? 'Someone';
          const label = `${name}${id === myId ? ' (you)' : ''}${isEditor ? '' : ', reading'}`;
          return (
            <li key={id} title={label} className="rounded-full" style={{ boxShadow: `0 0 0 2px ${isEditor ? colorForUser(id) : 'hsl(var(--border))'}` }}>
              <UserAvatar src={person?.avatar} name={name} size={26} alt={label} />
            </li>
          );
        })}
      </ul>
      <span className="whitespace-nowrap text-xs text-muted-foreground">
        {count} {count === 1 ? 'person' : 'people'} in this file
      </span>
    </div>
  );
}
