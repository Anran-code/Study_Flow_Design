import { useLayoutEffect, useRef, useState } from 'react'
import { Clock3, CornerDownRight, LockKeyhole, Check } from 'lucide-react'
import type { Task, TaskState } from '../api/types'
import { Person } from '../app/Shared'
import { formatDuration } from '../lib/time'

const states: Record<TaskState, string> = {
  TODO: '待开始', IN_PROGRESS: '进行中', REVIEW: '待验收', DONE: '已完成',
}

export function TaskStatus({ task }: { task: Task }) {
  return <span className={'task-state state-' + task.state}>
    {task.blocked ? <LockKeyhole size={13} /> : task.state === 'DONE' ? <Check size={14} /> : <i />}
    {states[task.state]}{task.blocked && ' · 阻塞'}
  </span>
}

// Longest predecessor path places independent tasks side by side in the same stage.
export function stagesFor(tasks: Task[]) {
  const stages: Task[][] = []
  const remaining = new Map(tasks.map(t => [t.id, t]))
  while (remaining.size) {
    const ready = [...remaining.values()].filter(t => t.predecessors.every(id => !remaining.has(id)))
    if (!ready.length) { stages.push([...remaining.values()]); break }
    stages.push(ready)
    ready.forEach(t => remaining.delete(t.id))
  }
  return stages
}

type Edge = { from: string; to: string; d: string }

export function TaskGraph({ stages, active, select, me, mine }: {
  stages: Task[][]; active: Task; select: (id: string) => void; me: string; mine: boolean
}) {
  const board = useRef<HTMLDivElement>(null)
  const [edges, setEdges] = useState<Edge[]>([])

  useLayoutEffect(() => {
    const host = board.current!
    const nodes = new Map([...host.querySelectorAll<HTMLElement>('[data-node]')].map(el => [el.dataset.node!, el]))
    const levels = new Map(stages.flatMap((stage, i) => stage.map(task => [task.id, i] as const)))
    function draw() {
      const box = host.getBoundingClientRect()
      const paths: Edge[] = []
      for (const stage of stages) for (const task of stage) {
        const target = nodes.get(task.id)!.getBoundingClientRect()
        for (const from of task.predecessors) {
          const source = nodes.get(from)?.getBoundingClientRect()
          if (!source) continue
          const x = source.right - box.left
          const y = source.top + source.height / 2 - box.top
          const tx = target.left - box.left - 5
          const ty = target.top + target.height / 2 - box.top
          const mid = (x + tx) / 2
          // Route dependencies skipping a column through the free space below the cards.
          const bottom = box.height - 10
          const d = levels.get(task.id)! - levels.get(from)! > 1
            ? `M${x},${y} H${x + 16} V${bottom} H${tx - 16} V${ty} H${tx}`
            : `M${x},${y} C${mid},${y} ${mid},${ty} ${tx - 4},${ty} H${tx}`
          paths.push({ from, to: task.id, d })
        }
      }
      setEdges(paths)
    }
    const observer = new ResizeObserver(draw)
    observer.observe(host)
    nodes.forEach(node => observer.observe(node))
    draw()
    return () => observer.disconnect()
  }, [stages])

  return <div className="graph-scroll">
    <div className="graph" ref={board}>
      <svg className="edges" aria-hidden="true">
        <defs>
          {['linked', 'other'].map(id => <marker key={id} id={id} markerWidth="6" markerHeight="7" refX="3" refY="3.5" orient="auto">
            <path d="M0 0L6 3.5L0 7Z" fill={id === 'linked' ? 'var(--accent)' : '#a6b7c2'} />
          </marker>)}
        </defs>
        {edges.map(({ from, to, d }) => {
          const linked = from === active.id || to === active.id
          return <path key={from + ':' + to} d={d} stroke={linked ? 'var(--accent)' : '#a6b7c2'} fill="none"
            strokeWidth="1.7" markerEnd={linked ? 'url(#linked)' : 'url(#other)'} />
        })}
      </svg>
      {stages.map((stage, i) => <div className="stage" key={i}>
        <div className="stage-name"><b>{String(i + 1).padStart(2, '0')}</b>{i ? '后续任务' : '无前置任务'}</div>
        <div className="stage-nodes">
          {stage.map(t => <button key={t.id} data-node={t.id}
            aria-pressed={t.id === active.id}
            className={'node' + (mine && me !== t.personId ? ' faded' : '')}
            onClick={() => select(t.id)}>
            <div className="between"><TaskStatus task={t} /><small><Clock3 size={14} />{formatDuration(t.durationSeconds)}</small></div>
            <strong>{t.title || '未命名任务'}</strong>
            <Person id={t.personId} mine={t.personId === me} />
            {t.predecessors.length > 0 && <small className="mobile-deps"><CornerDownRight size={14} />依赖 {t.predecessors.length} 项</small>}
          </button>)}
        </div>
      </div>)}
    </div>
  </div>
}
