# Annotated reference · PostgreSQL range constraints

Contributor: 雍致鸣 (2452016) · StudyFlow, Group 24 · Part II

PostgreSQL Global Development Group. [PostgreSQL 18 Documentation, `8.17, “Range Types”](https://www.postgresql.org/docs/18/rangetypes.html). Relevant sections: range bounds, date and time ranges, and constraints on ranges.

This documentation informs ADR-002, particularly the database invariant behind StudyFlow’s UC-08 confirmation. A student can belong to several course groups, so two otherwise valid proposals can compete for the same hour. Comparing an assignment’s version only detects changes within that assignment. The documentation shows how a PostgreSQL exclusion constraint can combine scalar equality with range overlap. StudyFlow adapts that pattern by replacing the example’s room identifier with a global student identifier and using a timestamp range with time zone. Our half-open interval convention allows one block to end precisely when the next starts, while still rejecting intersecting blocks for the same student.

The constraint protects the active reservation table. Immutable plan revisions retain historical time blocks for comparison and audit, without causing those blocks to occupy time again. This separation affects both the domain model and transaction design. The confirmation service locks the relevant calendars in a stable order, reads current occupancy, and replaces reservations in the same transaction as the plan pointer and the outbox event. The database constraint provides an additional check if a conflicting insertion reaches storage. The service still checks current permissions, proposal versions, required effort, dependencies, availability, and deadlines. A storage rejection is converted to a privacy-preserving conflict response.

The documentation establishes how to express the range rule. StudyFlow must verify that its deployment permits the required extension and that the complete transaction meets the SRS. The prototype should reproduce simultaneous confirmations with independent connections and test adjoining intervals, rollback after replacement, and response loss after commit.
