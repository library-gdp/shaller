import { useCallback, useEffect, useRef, useState } from 'react'
import { message as errorMessage } from './Common.tsx'
import { RefreshCw } from 'lucide-react'

export function useActivityData<T>(load: () => Promise<T>) {
  const [data, setData] = useState<T>()
  const [busy, setBusy] = useState(true)
  const [message, setMessage] = useState('')
  const [alert, setAlert] = useState(false)
  const [failed, setFailed] = useState(false)
  const request = useRef(0)
  const saving = useRef(false)

  const reload = useCallback(async (notice = '') => {
    if (saving.current) return
    const ticket = ++request.current
    setBusy(true)
    try {
      const result = await load()
      if (ticket !== request.current) return
      setData(result)
      setFailed(false)
      setAlert(!!notice)
      setMessage(notice)
    } catch (error) {
      if (ticket !== request.current) return
      setFailed(true)
      setAlert(true)
      setMessage(notice + ' 최신 정보를 불러오지 못했습니다. ' + errorMessage(error))
    } finally {
      if (ticket === request.current) setBusy(false)
    }
  }, [load])

  useEffect(() => {
    const refresh = () => void reload()
    refresh()
    window.addEventListener('online', refresh)
    return () => {
      request.current++
      window.removeEventListener('online', refresh)
    }
  }, [reload])

  async function run(action: () => Promise<T | void>, notice = '') {
    if (saving.current || busy) return
    const ticket = ++request.current
    saving.current = true
    setBusy(true)
    setMessage('')
    try {
      const result = await action()
      if (request.current !== ticket) return
      if (result) setData(result)
      setAlert(false)
      setMessage(notice)
    } catch (error) {
      if (request.current !== ticket) return
      saving.current = false
      await reload(errorMessage(error))
    } finally {
      saving.current = false
      if (ticket === request.current) setBusy(false)
    }
  }

  const feedback = <>
    {busy && <p className={data ? 'ac-pending' : 'muted'} role="status">
      {saving.current ? '처리 중…' : '불러오는 중…'}
    </p>}
    {!busy && message && <p role={alert ? 'alert' : 'status'}>{message}</p>}
    {failed && <button disabled={busy} onClick={() => reload()}><RefreshCw size={16}/> 다시 불러오기</button>}
  </>
  return { data, busy, failed, run, reload, feedback }
}
