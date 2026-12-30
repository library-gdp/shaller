import { useCallback, useState } from 'react';
import { ArrowLeft, Plus, ChevronRight } from 'lucide-react';
import type { Page } from '../contracts/common.ts';
import type { Api, Account } from './types.ts';
import { date, useAction, useDetailView, useList } from './Common.tsx';

type Post = {
  id: string; body: string; author_id: number; nickname: string; created_at: number;
  version: number; deleted_at: number | null;
};
type Props = Account & { api: Api };
type ThreadProps = Props & { refresh(): void };

function Compose({ api, parent_id, post, cancel, saved, refresh }: {
  api: Api; parent_id?: string; post?: Post; cancel?(): void; refresh?(): void; saved(post: Post): void;
}) {
  const [body, set] = useState(post?.body ?? '');
  const [version, accept] = useState(post?.version);
  const [id, renew] = useState(() => crypto.randomUUID());
  const action = useAction();
  const title = post ? '내용 수정' : parent_id ? '댓글 쓰기' : '공지 쓰기';
  return <form className="stack" onSubmit={e => {
    e.preventDefault();
    void action.run(async () => {
      const result = post ? await api.send<Post>('PATCH', 'posts/' + post.id, { body }, version).catch(error => {
          if (error.status === 409) refresh?.();
          throw error;
        })
        : await api.send<Post>('POST', 'posts', { body, parent_id, id });
      set('');
      renew(crypto.randomUUID());
      saved(result);
    }, '등록했어요.');
  }}>
    {post && post.version !== version && <div className="stack">
      <strong>다른 곳에서 수정했어요. 최신 글을 확인하세요.</strong>
      <p className="post-body">{post.body}</p>
      <button type="button" onClick={() => accept(post.version)}>확인 후 내 수정 계속하기</button>
    </div>}
    <label>{title}<textarea required maxLength={20000} rows={parent_id ? 3 : 6} value={body}
      disabled={action.busy} onChange={e => { set(e.target.value); renew(crypto.randomUUID()); }}/></label>
    <div className="row">
      <button className="primary" disabled={action.busy || !body.trim() || post?.version !== version}>{post ? '수정 저장' : '등록'}</button>
      {cancel && <button disabled={action.busy} type="button" onClick={cancel}>취소</button>}
    </div>
    {action.status}
  </form>;
}

function Article({ post, me, study, admin, api, refresh }: ThreadProps & { post: Post }) {
  const [editing, edit] = useState(false);
  const action = useAction();
  const mine = post.author_id === me.id;
  if (post.deleted_at !== null) return <p className="muted">삭제된 글입니다.</p>;
  return <article className="stack">
    <div><strong>{post.nickname}</strong><small>{date(post.created_at, study.zone)}</small></div>
    {editing ? <Compose api={api} post={post} refresh={refresh} cancel={() => edit(false)} saved={() => { edit(false); refresh(); }}/> :
      <>
        <p className="post-body">{post.body}</p>
        {(mine || admin) && <div className="row">
          {mine && <button disabled={action.busy} onClick={() => edit(true)}>수정</button>}
          <button className="danger" disabled={action.busy} onClick={() => {
            if (confirm('이 글을 삭제할까요? 되돌릴 수 없어요.')) void action.run(async () => {
              try { await api.send('DELETE', 'posts/' + post.id, {}, post.version); }
              finally { refresh(); }
            });
          }}>삭제</button>
        </div>}
      </>}
    {action.status}
  </article>;
}

function Thread(props: ThreadProps & { id: string }) {
  const { id, api } = props;
  const [post, set] = useState<Post>();
  const load = useCallback(async (cursor: number) => {
    const result = await api.get<Post & { comments: Page<Post> }>('posts/' + id + '?cursor=' + cursor);
    set(result);
    return result.comments;
  }, [api, id]);
  const comments = useList(load);
  function refresh() { props.refresh(); void comments.refresh(); }
  return <section className="panel stack">
    {post && <Article {...props} post={post} refresh={refresh}/>}
    <h2>댓글</h2>
    {comments.empty && <p className="muted">첫 댓글을 남겨 보세요.</p>}
    {comments.items.map(item => <Article key={item.id} {...props} post={item} refresh={refresh}/>)}
    {comments.tail}
    {post?.deleted_at === null && <Compose api={api} parent_id={id} saved={refresh}/>}
  </section>;
}

export default function Board(props: Props) {
  const { api, study } = props;
  const [selected, select] = useState<string>();
  const view = useDetailView();
  const list = useList(useCallback((cursor: number) => api.get<Page<Post>>('posts?cursor=' + cursor), [api]));
  return <div className="stack browse" data-detail={view.open}>
    <div className="row"><h1>게시판</h1><button className="primary list-action" onClick={event => {
      select(undefined);
      view.show(event.currentTarget, true);
    }}><Plus size={18}/>공지 쓰기</button></div>
    <div className="split panes">
      <section className="panel stack">
        <h2>공지사항</h2>
        {list.empty && <p className="muted">아직 등록된 공지가 없어요.</p>}
        {list.items.map(post => <button className="notice" key={post.id} aria-pressed={selected === post.id}
          onClick={event => { select(post.id); view.show(event.currentTarget); }}>
          <span>{post.deleted_at !== null ? '삭제된 글입니다.' : post.body.slice(0, 72)}
            <small>{post.nickname} · {date(post.created_at, study.zone)}</small></span>
          <ChevronRight size={18}/>
        </button>)}
        {list.tail}
      </section>
      <div id="thread" className="stack detail-pane" ref={view.detail} tabIndex={-1}
        role="region" aria-label={selected ? '공지 상세' : '새 공지'}>
        <button className="back-link list-return" onClick={view.close}><ArrowLeft size={17}/>공지 목록</button>
        {selected ? <Thread key={selected} {...props} id={selected} refresh={() => void list.refresh()}/> :
          <section className="panel"><Compose api={api} saved={p => { select(p.id); view.show(); void list.refresh(); }}/></section>}
      </div>
    </div>
  </div>;
}
