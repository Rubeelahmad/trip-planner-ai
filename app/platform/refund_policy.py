"""The published refund policy: one source for the public page, the refund form, the invoice footer and the notifications, so
what a customer is told always matches what the platform does (see docs/BOOKING_PAYMENTS_AND_INVOICES.md)."""
from app.config import settings

POLICY_VERSION = "2026-10"


def policy() -> dict:
    hours = settings.refund_review_hours
    return {
        "version": POLICY_VERSION,
        "review_hours": hours,
        "summary": (
            f"Every refund request is reviewed by the Plan To Travel team. We acknowledge it straight away and update you within {hours} hours. "
            "Approved refunds go back to the original payment method only."
        ),
        "sections": [
            {"title": "How to ask", "body": "Use the Request a refund page with your booking or payment reference and the email address on the booking, or ask the agency or customer service you booked through: they can open the request for you. One request can be open for a booking at a time."},
            {"title": "What happens next", "body": f"1) Request received. 2) Under review by the Plan To Travel team. 3) We may ask you or the agency for more information. 4) Approved or declined, with a reason. 5) The refund is sent to your original payment method. We update you at each step and aim to give you a decision within {hours} hours of the request."},
            {"title": "What can be refunded", "body": "The amount depends on the airline's or hotel's own fare rules and cancellation terms for your booking. A booking that could not be issued (for example because the fare changed before ticketing) is refunded in full. Where the supplier keeps a penalty or a non-refundable part, that part is not refunded. Service fees and commissions are returned in the same proportion as the amount refunded."},
            {"title": "Cancelling is not the same as refunding", "body": "Cancelling the airline or hotel booking and refunding the payment are two separate steps. We confirm the supplier cancellation first so money is never returned while a ticket or reservation is still valid."},
            {"title": "How the money comes back", "body": "Refunds are paid to the card or payment method used for the booking, never to a different account. Your bank usually shows it within 5 to 10 business days after we send it. Payment processing fees may not be recoverable and are part of the amount you are told before approval."},
            {"title": "If we decline", "body": "You will always get a reason. You can send more information through the agency or customer service you booked through and we will look again."},
        ],
    }


def invoice_terms() -> str:
    return (f"Refunds are reviewed by Plan To Travel and, where approved, returned to the original payment method; the refundable amount follows the supplier's "
            f"fare rules. A decision is given within {settings.refund_review_hours} hours of a request. See the refund policy for details.")
