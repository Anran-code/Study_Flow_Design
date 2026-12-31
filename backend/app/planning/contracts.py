from typing import Literal
from pydantic import Field, model_validator
from ..contracts import DTO, Interval


class Boundary(Interval):
    source: Literal['OFFICIAL_DEADLINE', 'USER_LIMIT'] = 'USER_LIMIT'


class Block(Interval):
    taskId: str = Field(min_length=1, max_length=128)
    personId: str = Field(min_length=1, max_length=128)
    fixed: bool = False


class PlanningRequest(DTO):
    clientRequestId: str = Field(min_length=1, max_length=128)
    operation: Literal['GENERATE', 'REPLAN'] = 'GENERATE'
    basePlanRevisionId: str | None = None
    planningBoundary: Boundary
    keepTaskIds: list[str] = Field(default_factory=list, max_length=1000)
    # Absent for a full run. Preserve the payload of previously queued requests.
    adjustTaskIds: list[str] | None = Field(default=None, min_length=1, max_length=1000,
                                            exclude_if=lambda value: value is None)
    assistantEnabled: bool = False
    intentText: str = Field(default='', max_length=2000)
    # T1, T2, ... in the order shown when the user wrote the AI request.
    # Omit absent values so requests saved before this field replay unchanged.
    expectedTaskIds: list[str] | None = Field(default=None, exclude_if=lambda value: value is None)
    expectedInputVersion: int | None = Field(default=None, ge=0, exclude_if=lambda value: value is None)
    preference: Literal['EARLY_FINISH', 'KEEP_CURRENT'] | None = None
    # Explicit selection until the team reviews the comparison evidence.
    algorithm: Literal['LIGHTWEIGHT', 'CP_SAT', 'AI']
    inputMode: Literal['AUTOMATIC', 'MANUAL'] = 'AUTOMATIC'
    candidateBlocks: list[Block] = Field(default_factory=list, max_length=1000)

    @model_validator(mode='after')
    def coherent(self):
        if self.adjustTaskIds is not None and (
            self.operation != 'REPLAN' or self.inputMode != 'AUTOMATIC' or self.expectedInputVersion is None
        ):
            raise ValueError('Local replanning requires the current task version and an existing plan')
        if self.algorithm == 'AI' and (self.inputMode != 'AUTOMATIC' or not self.assistantEnabled
                                       or self.preference is not None or not self.intentText.strip()):
            raise ValueError('AI scheduling requires an explicit natural-language request')
        if self.inputMode == 'AUTOMATIC' and self.candidateBlocks:
            raise ValueError('Automatic requests cannot supply candidate blocks')
        for value in [self.planningBoundary, *self.candidateBlocks]:
            if value.startAt.microsecond or value.endAt.microsecond:
                raise ValueError('Times must use integer seconds')
        return self
