export function classifyTicketAttendee(order, ticket) {
  const ticketTypeId = ticket?.ticket_type_id || null;
  const lineItem = (order?.line_items || []).find(item =>
    ticketTypeId && item?.item_id === ticketTypeId
  );
  const labels = [
    lineItem?.description,
    lineItem?.name,
    ticket?.description,
    ticket?.ticket_type?.name
  ].filter(Boolean).join(" ").toLowerCase();

  // Ticket Tailor issued tickets carry ticket_type_id; in the order payload this
  // matches line_items[].item_id. Use the ticket product label, never age/name.
  if (/\badditional\s+adult\b/.test(labels)) return "adult";
  if (/\badult\b/.test(labels) && !/\bchild\b/.test(labels)) return "adult";
  return "child";
}
