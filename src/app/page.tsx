import { getVisitor } from '@/components/providers/visitor';
import Landing from './Landing';

export default async function Home() {
  return <Landing isSignedIn={!!(await getVisitor())} />;
}
