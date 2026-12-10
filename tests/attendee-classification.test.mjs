import test from "node:test";
import assert from "node:assert/strict";
import { classifyTicketAttendee } from "../netlify/functions/attendee-classification.mjs";

test("classifies an Additional Adult using the matching Ticket Tailor line item", () => {
  const order = {
    line_items: [
      { item_id: "adult-type", description: "Christmas Experience Tickets - Additional Adult" },
      { item_id: "child-type", description: "Group Child Capacity - Child - Christmas Experience" }
    ]
  };
  assert.equal(classifyTicketAttendee(order, {
    ticket_type_id: "adult-type",
    custom_questions: [{ question: "Child's age", answer: "16+" }]
  }), "adult");
});

test("keeps child-capacity tickets classified as children", () => {
  const order = { line_items: [{ item_id: "child-type", description: "Group Child Capacity - Child - Christmas Experience" }] };
  assert.equal(classifyTicketAttendee(order, { ticket_type_id: "child-type" }), "child");
});

test("does not infer adult status from a person's age or name", () => {
  assert.equal(classifyTicketAttendee({}, {
    first_name: "Alex",
    custom_questions: [{ question: "Child's age", answer: "16+" }]
  }), "child");
});

test("does not infer adult status from an unrelated ticket label", () => {
  const order = { line_items: [{ item_id: "test", description: "Santa Experience" }] };
  assert.equal(classifyTicketAttendee(order, { ticket_type_id: "test" }), "child");
});
