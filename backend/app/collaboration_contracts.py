"""Request bodies for the D-01 collaboration module.

Kept in a separate file so the shared contracts.py owned by Yong stays untouched
apart from the imports he already exports. Every model forbids extra fields, so a
typo in the client is a 422 instead of a silently ignored field.
"""
from pydantic import Field, AwareDatetime
from .contracts import DTO


class AssignmentUpdate(DTO):
    title: str | None = Field(default=None, min_length=1, max_length=200)
    description: str | None = Field(default=None, max_length=2000)
    deadline: AwareDatetime | None = None


class RequirementCreate(DTO):
    text: str = Field(min_length=1, max_length=2000)
    # ORIGINAL = extracted from the assignment text, must carry an origin.
    # USER_SUPPLEMENT = added by a person.
    source: str = Field(pattern='^(ORIGINAL|USER_SUPPLEMENT)$')
    origin: str | None = Field(default=None, max_length=500)


class RequirementUpdate(DTO):
    text: str | None = Field(default=None, min_length=1, max_length=2000)
    origin: str | None = Field(default=None, max_length=500)


class RequirementConfirm(DTO):
    confirmed: bool


class TaskCreate(DTO):
    title: str = Field(min_length=1, max_length=200)
    personId: str = Field(min_length=1, max_length=100)
    durationSeconds: int = Field(gt=0, le=86400)
    deadline: AwareDatetime
    predecessors: list[str] = Field(default_factory=list, max_length=100)
    requirementIds: list[str] = Field(default_factory=list, max_length=100)


class TaskUpdate(DTO):
    title: str | None = Field(default=None, min_length=1, max_length=200)
    personId: str | None = Field(default=None, min_length=1, max_length=100)
    durationSeconds: int | None = Field(default=None, gt=0, le=86400)
    deadline: AwareDatetime | None = None
    predecessors: list[str] | None = Field(default=None, max_length=100)
    requirementIds: list[str] | None = Field(default=None, max_length=100)


class TaskStateChange(DTO):
    state: str = Field(pattern='^(TODO|IN_PROGRESS|REVIEW|DONE)$')
    reason: str | None = Field(default=None, max_length=500)


class TaskBlock(DTO):
    blocked: bool
    reason: str | None = Field(default=None, max_length=500)


class Replacement(DTO):
    url: str = Field(min_length=1, max_length=2000)
    label: str | None = Field(default=None, max_length=200)


class EvidenceCreate(Replacement):
    kind: str = Field(default='LINK', pattern='^(LINK|FILE)$')
    taskIds: list[str] = Field(default_factory=list, max_length=100)
    requirementIds: list[str] = Field(default_factory=list, max_length=100)


class EvidenceVerify(DTO):
    verified: bool
