import type { LegalParty } from "./party"
import { type LegalDocumentBody, paragraph, section } from "./types"

export const buildDpa = (party: LegalParty): LegalDocumentBody => ({
  intro: [
    paragraph(
      `This Data Processing Addendum describes how ${party.named} processes personal data on behalf of customers when providing the Services. This page is for informational purposes and does not replace or override your signed agreement with ${party.legal}.`,
    ),
  ],
  sections: [
    section("1. Scope", [
      paragraph(
        `This DPA applies when ${party.legal} processes personal data as a processor for a customer acting as controller, or as a sub-processor acting on behalf of another processor.`,
      ),
    ]),
    section("2. Roles of the Parties", [
      paragraph(
        "Customer: determines the purposes and means of processing personal data submitted to the Services.",
      ),
      paragraph(
        `${party.legal}: processes personal data only on documented instructions from the customer, unless otherwise required by law.`,
      ),
    ]),
    section("3. Processing Details", [
      paragraph(
        "Processing may include collection, storage, organization, transmission, and deletion of personal data in order to provide messaging, support, automation, analytics, and related platform features.",
      ),
      paragraph(
        "Categories of data may include identifiers, contact details, communication content, metadata, and technical usage data as provided by customers or generated through use of the Services.",
      ),
    ]),
    section("4. Confidentiality and Security", [
      paragraph(
        `${party.legal} maintains administrative, technical, and organizational safeguards designed to protect personal data against unauthorized access, loss, misuse, alteration, or disclosure.`,
      ),
    ]),
    section("5. Sub-processors", [
      paragraph(
        `${party.legal} may engage sub-processors to support delivery of the Services (for example, cloud hosting, payment processing, and infrastructure providers). ${party.legal} remains responsible for sub-processor performance as required under applicable law.`,
      ),
    ]),
    section("6. International Transfers", [
      paragraph(
        `Where personal data is transferred internationally, ${party.legal} uses recognized transfer mechanisms, such as contractual safeguards, where required by applicable data protection law.`,
      ),
    ]),
    section("7. Assistance and Data Subject Rights", [
      paragraph(
        `Taking into account the nature of processing, ${party.legal} provides reasonable assistance so customers can respond to requests related to access, deletion, correction, restriction, portability, and objection rights.`,
      ),
    ]),
    section("8. Incident Notification", [
      paragraph(
        `${party.legal} will notify customers without undue delay after becoming aware of a confirmed personal data breach affecting customer data processed under this DPA.`,
      ),
    ]),
    section("9. Return or Deletion", [
      paragraph(
        `Upon termination of Services and subject to applicable law, ${party.legal} will delete or return personal data in accordance with contractual terms and documented customer instructions.`,
      ),
    ]),
    section("10. Contact", [
      paragraph(
        `For DPA requests, signed annexes, or security and privacy questions, contact ${party.email}.`,
      ),
    ]),
  ],
})
