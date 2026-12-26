import { handle } from '../../../../server/usecases/http.ts';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

function route(request: Request) {
  return handle(request);
}

export { route as GET, route as POST, route as PUT, route as PATCH, route as DELETE, route as OPTIONS };
