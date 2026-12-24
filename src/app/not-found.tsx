import { NotFoundMessage } from '@/components/not-found-message';

// Next's built-in 404 page uses inline styles, which the Content-Security-Policy blocks.
export default function NotFound() {
  return (
    <main>
      <NotFoundMessage />
    </main>
  );
}
