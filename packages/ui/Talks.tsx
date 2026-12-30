import { useRef, useState } from 'react'
import { ChevronDown, Download, ExternalLink, FileUp, Link2, Mic2 } from 'lucide-react'
import type { RoundProps } from './Meeting.tsx'
import type { Detail } from './rounds.ts'

export default function Talks(props: RoundProps) {
  const { round, me, api, run, go } = props
  const [draft, setDraft] = useState<string>()
  const own = round.participants.find(p => p.member_id === me.id)
  const speakers = round.participants.filter(p => p.signed_up || p.presented)
  const open = round.closed_at === null
  const registration = open && Date.now() < round.starts * 1000 && <form className="ac-signup" onSubmit={event => {
    event.preventDefault()
    void run(async () => {
      const result = await api.send<Detail>('PUT', 'meetings/' + round.id + '/signup',
        { title: draft ?? own?.title ?? null }, round.version)
      setDraft(undefined)
      return result
    }, own?.signed_up ? '발표 제목을 저장했어요.' : '발표를 신청했어요. 내 발표에서 자료를 추가할 수 있어요.')
  }}>
    <label>발표 제목 (선택)<input maxLength={500} value={draft ?? own?.title ?? ''}
      onChange={event => setDraft(event.target.value)} placeholder="제목 없이 신청해도 돼요"/></label>
    <button><Mic2 size={17}/> {own?.signed_up ? '제목 저장' : '발표 신청'}</button>
  </form>
  return <section className="panel stack ac-talks">
    <div className="row ac-between"><h2>발표와 자료</h2><span className="ac-tag">{speakers.length}명</span></div>
    {own?.signed_up ? open && (registration || !own.presented) && <details className="ac-own">
      <summary><Mic2 size={18}/> 내 발표 · {registration ? '제목 수정' : ''}{registration && !own.presented && ' 및 '}{!own.presented && '자료 추가'}<ChevronDown size={18}/></summary>
      {registration}
      {!own.presented && <Materials {...props}/>}
    </details> : registration}
    {!speakers.length && <div className="ac-empty">
      <Mic2 size={32}/>
      <p>{open ? '아직 신청한 발표자가 없어요.' : '등록된 발표가 없습니다.'}</p>
    </div>}
    {speakers.map(person => <article className="stack ac-entry ac-talk" key={person.member_id}>
      <div className="row ac-between">
        <button className="ac-link" onClick={() => go('members', person.member_id)}>
          <span className="initial" aria-hidden="true">{Array.from(person.nickname)[0]}</span>
          <span>{person.nickname}</span>
        </button>
        <small className="muted">{person.presented ? '발표 완료' : open ? '신청' : '미발표'}</small>
      </div>
      <strong>{person.title || '무제'}</strong>
      {round.materials.filter(item => item.member_id === person.member_id).map(item =>
        <button key={item.id} className="ac-file" onClick={() => run(async () => {
          const path = 'materials/' + item.id
          if (item.filename) await api.download(path, item.filename)
          else await api.open((await api.get<{ url: string }>(path)).url)
        })}>
          {item.filename ? <Download size={16}/> : <ExternalLink size={16}/>}
          <span>{item.filename || item.url}</span>
        </button>)}
    </article>)}
  </section>
}

function Materials({ round, api, run }: RoundProps) {
  const fileId = useRef('')
  const linkId = useRef('')
  const [progress, setProgress] = useState<number>()
  const [error, setError] = useState('')
  function upload(form: HTMLFormElement, kind: 'file' | 'link') {
    const fields = new FormData(form)
    const file = fields.get('file') as File | null
    const url = String(fields.get('url') ?? '').trim()
    if (file && (!file.size || file.size > 10 * 1024 ** 2)) {
      setError('내용이 있는 10 MiB 이하 파일을 선택해 주세요.')
      return
    }
    if (kind === 'link' && !/^https:\/\//i.test(url)) {
      setError('https://로 시작하는 링크를 입력해 주세요.')
      return
    }
    setError('')
    const key = kind === 'file' ? fileId : linkId
    key.current ||= crypto.randomUUID()
    fields.set('id', key.current)
    void run(async () => {
      try {
        setProgress(0)
        const path = 'meetings/' + round.id
        await api.send('POST', path + '/materials', file ? fields : { id: key.current, url }, round.version, setProgress)
        const result = await api.get<Detail>(path)
        key.current = ''
        form.reset()
        return result
      } finally { setProgress(undefined) }
    }, kind === 'file' ? '발표 자료를 올렸어요.' : '자료 링크를 추가했어요.')
  }
  return <div className="stack ac-entry">
    <h3>내 발표 자료</h3>
    <form className="stack" onSubmit={event => { event.preventDefault(); upload(event.currentTarget, 'file') }}>
      <label>파일 · 최대 10 MiB<input type="file" name="file" required accept=".pdf,.png,.jpg,.jpeg,.txt"
        onChange={() => { fileId.current = '' }}/></label>
      <small className="muted">PDF, PNG, JPG, TXT</small>
      <button><FileUp size={16}/> 파일 올리기</button>
    </form>
    <form className="stack" onSubmit={event => { event.preventDefault(); upload(event.currentTarget, 'link') }}>
      <label>자료 링크<input name="url" type="url" maxLength={4096} required placeholder="https://"
        onChange={() => { linkId.current = '' }}/></label>
      <button><Link2 size={16}/> 링크 추가</button>
    </form>
    {error && <small role="alert">{error}</small>}
    {progress !== undefined && <label>전송 중 {progress}%<progress value={progress} max={100}/></label>}
  </div>
}
