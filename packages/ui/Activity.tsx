import type { ScreenProps } from './types.ts'
import Meeting from './Meeting.tsx'
import Members from './Members.tsx'
import History from './History.tsx'

export default function Activity(props: ScreenProps) {
  const Screen = props.page === 'history' ? History : props.page === 'members' ? Members : Meeting
  return <div className="activity">
    <Screen key={[props.me.id, props.page, props.id].join('/')} {...props} />
  </div>
}
