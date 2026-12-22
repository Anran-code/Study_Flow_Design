-- Groups remain the single boundary for access to all of their assignments.
ALTER TABLE workspace ADD COLUMN display_name text;

-- A row exists only while the invitation is pending. Membership starts on acceptance.
CREATE TABLE workspace_invitation (
    id text PRIMARY KEY,
    workspace_id text NOT NULL,
    assignment_id text NOT NULL,
    inviter_id text NOT NULL REFERENCES person,
    invitee_id text NOT NULL REFERENCES person,
    created_at timestamptz NOT NULL DEFAULT now(),
    FOREIGN KEY (workspace_id, assignment_id) REFERENCES assignment(workspace_id, id),
    UNIQUE (workspace_id, invitee_id)
);
CREATE INDEX invitation_inbox ON workspace_invitation(invitee_id);
CREATE INDEX membership_person ON membership(person_id);
CREATE INDEX assignment_workspace ON assignment(workspace_id, created_at);
