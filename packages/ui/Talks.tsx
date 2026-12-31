import { useEffect, useRef, useState } from 'react'
import { Download, ExternalLink, FileUp, Link2, Mic2, Pencil } from 'lucide-react'
import type { RoundProps } from './Meeting.tsx'
import { saveMaterial, type Detail } from './rounds.ts'

export default function Talks(props: RoundProps) {
  const { round, me, api, run, go, phase } = props
  const [draft, setDraft] = useState<string>()
  const own = round.participants.find(p => p.member_id === me.id)
  const ownCard = useRef<HTMLElement>(null)
  const submitted = useRef(false)
  useEffect(() => {
    if (!submitted.current) return
    submitted.current = false
    ownCard.current?.focus({ preventScroll: true })
    ownCard.current?.scrollIntoView({ block: 'nearest' })
  }, [round])
  const speakers = round.participants.filter(p => p.signed_up || p.presented)
  const canSignUp = phase === 'upcoming'
  const registration = canSignUp && <form className="ac-signup" onSubmit={event => {
    event.preventDefault()
    void run(async () => {
      const result = await api.send<Detail>('PUT', 'meetings/' + round.id + '/signup',
        { title: draft ?? own?.title ?? null }, round.version)
      submitted.current = true
      setDraft(undefined)
      return result
    })
  }}>
    <label>발표 제목 (선택)<input maxLength={500} value={draft ?? own?.title ?? ''} autoFocus={own?.signed_up}
      onChange={event => setDraft(event.target.value)} placeholder="나중에 입력 가능"/></label>
    <div className="row">
      {own?.signed_up && <button type="button" onClick={() => setDraft(undefined)}>취소</button>}
      <button type="submit"><Mic2 size={17}/> {own?.signed_up ? '제목 저장' : '발표 신청'}</button>
    </div>
  </form>

  // A new presenter can attach material in place, even when the list is long.
  const ordered = own?.signed_up && phase !== 'closed' ? [own, ...speakers.filter(p => p !== own)] : speakers
  return <section className="panel stack ac-talks" tabIndex={-1} aria-label="발표와 자료">
    <div className="row ac-between"><h2>발표와 자료</h2><span className="ac-tag">{speakers.length}명</span></div>
    {!own?.signed_up && registration}
    {phase === 'started' && !own?.signed_up && <small>모임이 시작되어 발표 신청을 마감했어요.</small>}
    {!speakers.length && <div className="ac-empty">
      <Mic2 size={30}/>
      <p>{canSignUp ? '첫 발표자가 되어 보세요.' : '등록된 발표가 없어요.'}</p>
    </div>}
    {ordered.map(person => {
      const mine = person === own && person.signed_up && phase !== 'closed'
      return <article className="stack ac-entry ac-talk" key={person.member_id} tabIndex={-1} ref={mine ? ownCard : null}
        aria-label={person.nickname + '님의 발표'} data-speaker={person.member_id}>
        <div className="row ac-between">
          <button className="ac-link" onClick={() => go('members', person.member_id)}>
            <span className="initial" aria-hidden="true">{Array.from(person.nickname)[0]}</span>
            <span>{person.nickname}{mine && ' (나)'}</span>
          </button>
          <small className={mine ? 'ac-tag' : 'muted'} role={mine ? 'status' : undefined}>
            {person.presented ? '발표 완료' : phase === 'closed' ? '미발표' : mine ? '신청 완료' : '신청'}
          </small>
        </div>
        {mine && canSignUp && draft !== undefined ? registration : <div className="row ac-between">
          <h3>{person.title || '무제'}</h3>
          {mine && canSignUp && <button className="back-link" onClick={() => setDraft(person.title ?? '')}>
            <Pencil size={15}/> 제목 수정
          </button>}
        </div>}
        {round.materials.filter(item => item.member_id === person.member_id).map(item =>
          <button key={item.id} className="ac-file" onClick={() => run(async () => {
            const path = 'materials/' + item.id
            if (item.filename) await api.download(path, item.filename)
            else await api.open((await api.get<{ url: string }>(path)).url)
          })}>
            {item.filename ? <Download size={16}/> : <ExternalLink size={16}/>}
            <span>{item.filename || item.url}</span>
          </button>)}
        {mine && !person.presented && <Materials {...props}/>}
      </article>
    })}
  </section>
}

function Materials({ round, me, api, run }: RoundProps) {
  const fileId = useRef('')
  const linkId = useRef('')
  const pick = useRef<HTMLButtonElement>(null)
  const chooser = useRef<HTMLInputElement>(null)
  const link = useRef<HTMLInputElement>(null)
  const [filename, setFilename] = useState('')
  const [linkOpen, setLinkOpen] = useState(false)
  const [notice, setNotice] = useState('')
  const [progress, setProgress] = useState<number>()
  const [error, setError] = useState('')
  function upload(form: HTMLFormElement, kind: 'file' | 'link') {
    const fields = new FormData(form)
    const file = fields.get('file') as File | null
    const url = String(fields.get('url') ?? '').trim()
    setNotice('')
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
        const result = await saveMaterial(api, round, me.id, fields, setProgress)
        key.current = ''
        form.reset()
        if (kind === 'link') setLinkOpen(false)
        setNotice(kind === 'file' ? '발표 자료를 올렸어요.' : '자료 링크를 추가했어요.')
        return result
      } finally { setProgress(undefined) }
    })
  }
  return <div className="stack ac-materials">
    <div className="ac-choice">
      <button ref={pick} onClick={() => chooser.current?.click()}><FileUp size={16}/> 파일 선택</button>
      <button aria-expanded={linkOpen} onClick={() => {
        setLinkOpen(!linkOpen)
        if (!linkOpen) requestAnimationFrame(() => link.current?.focus())
        setNotice('')
        setError('')
      }}><Link2 size={16}/> 링크 추가</button>
    </div>
    <small>발표 전까지 추가할 수 있어요. PDF, PNG, JPG, TXT · 최대 10 MiB</small>
    <form hidden={!filename} onSubmit={event => { event.preventDefault(); upload(event.currentTarget, 'file') }}
      onReset={() => {
        fileId.current = ''
        setFilename('')
        setError('')
      }}>
      <input hidden ref={chooser} type="file" name="file" accept=".pdf,.png,.jpg,.jpeg,.txt"
        onChange={event => {
          fileId.current = ''
          setFilename(event.target.files?.[0]?.name ?? '')
          setError('')
          setNotice('')
        }}/>
      {filename && <div className="stack">
        <strong>{filename}</strong>
        <div className="ac-choice">
          <button type="reset" onClick={() => pick.current?.focus()}>선택 해제</button>
          <button className="primary">파일 올리기</button>
        </div>
      </div>}
    </form>
    <form className="stack" hidden={!linkOpen} onSubmit={event => { event.preventDefault(); upload(event.currentTarget, 'link') }}>
      <label>자료 링크<input ref={link} name="url" type="url" maxLength={4096} required placeholder="https://"
        onChange={() => { linkId.current = '' }}/></label>
      <button className="primary">링크 저장</button>
    </form>
    {error && <small role="alert">{error}</small>}
    {notice && <small role="status">{notice}</small>}
    {progress !== undefined && <label>전송 중 {progress}%<progress value={progress} max={100}/></label>}
  </div>
}
