const labels: Record<string, string> = {
  UNKNOWN_AVAILABILITY: '负责人尚未确认该时段是否可用，请先补充可用时间',
  UNCONFIRMED_REQUIREMENTS: '请先在“作业要求确认”页确认全部要求，再重新排程',
  FIXED_CONFLICT: '固定任务与当前约束冲突，请核对已安排的时间',
  SCHEDULE_CONFLICT: '该时段已被其他作业占用',
  NO_TASKS: '请先添加需要排程的任务',
  INVALID_MEMBER: '请为任务指定当前小组的成员',
  UNKNOWN_FIXED_TASK: '指定的固定任务已不存在',
  AMBIGUOUS_TASK_REFERENCE: '偏好中有重名的任务或成员。请删除有歧义的名称，点选对应任务插入编号后再提交',
  MISSING_FIXED_BLOCK: '固定任务缺少原计划时段',
  DUPLICATE_TASK: '任务重复',
  INVALID_DURATION: '请检查任务的预计工时',
  DEPENDENCY_CYCLE: '任务依赖形成了循环',
  INVALID_BOUNDARY: '请检查排程时间范围，结束时间必须晚于当前时间和开始时间',
  OUTSIDE_AVAILABILITY: '超出负责人已确认的可用时段',
  CANDIDATE_OVERLAP: '同一负责人存在时间重叠',
  DEPENDENCY_ORDER: '后继任务早于前置任务结束',
  DURATION_OR_DEADLINE: '工时与预计不符，或超过截止时间',
  WRONG_ASSIGNEE: '负责人与任务不一致',
  MISSING_TASKS: '草案遗漏了任务',
  UNKNOWN_OR_DUPLICATE_TASK: '任务重复或不属于本作业',
  FIXED_BLOCK_CHANGED: '已进行/已完成的任务被移动',
  INCOMPLETE_BASIS: '草案依据缺少参与成员的可用时间版本',
  PAST_OR_OUTSIDE_BOUNDARY: '时间已过去或超出规划边界',
  INVALID_TIME: '时间格式或区间无效',
  INVALID_DEPENDENCY: '依赖任务不存在',
}

export function violationLabel(code: string): string {
  return labels[code] ?? '排程条件不满足，请检查任务和可用时间'
}
