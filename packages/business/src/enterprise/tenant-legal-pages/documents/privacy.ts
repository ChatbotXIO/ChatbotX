import { contactDetails, hostedLink, type LegalParty } from "./party"
import { bulletList, type LegalDocumentBody, paragraph, section } from "./types"

export const buildPrivacy = (party: LegalParty): LegalDocumentBody => {
  const cookieLink = hostedLink(party, "cookie-policy")
  const dpaLink = hostedLink(party, "dpa")

  return {
    intro: [
      paragraph("this Application collects some Personal Data from its Users."),
      paragraph(
        "This document contains a section dedicated to Californian consumers and their privacy rights.",
      ),
      paragraph(
        "This document contains a section dedicated to Brazilian Users and their privacy rights.",
      ),
      paragraph(
        "This document can be printed for reference by using the print command in the settings of any browser.",
      ),
    ],
    sections: [
      section("Owner and Data Controller", [
        bulletList(contactDetails(party, "Contact Email")),
        paragraph(
          `${party.legal} is the Data Controller for the Personal Data of the Users who register with this Application.`,
        ),
        paragraph(
          `Where a customer of the Owner uses this Application to process the Personal Data of its own contacts, the customer decides why and how that Personal Data is processed, and the Owner processes it on the customer's documented instructions under the Data Processing Agreement${dpaLink}.`,
        ),
        paragraph(
          "Contacts of a customer should turn to that customer to exercise their rights.",
        ),
      ]),
      section("Types of Data collected", [
        paragraph(
          "Among the types of Personal Data that WE collect, by itself or through third parties, there are:\nTracker; Usage Data; email address; first name; last name; phone number; payment info; Data communicated while using the service; various types of Data.",
        ),
        paragraph(
          "Complete details on each type of Personal Data collected are provided in the dedicated sections of this privacy policy or by specific explanation texts displayed prior to the Data collection.\nPersonal Data may be freely provided by the User, or, in case of Usage Data, collected automatically when using this Application.\nUnless specified otherwise, all Data requested by this Application is mandatory and failure to provide this Data may make it impossible for this Application to provide its services. In cases where this Application specifically states that some Data is not mandatory, Users are free not to communicate this Data without consequences to the availability or the functioning of the Service.\nUsers who are uncertain about which Personal Data is mandatory are welcome to contact the Owner.\nAny use of Cookies – or of other tracking tools – by this Application or by the owners of third-party services used by this Application serves the purpose of providing the Service required by the User, in addition to any other purposes described in the present document and in the Cookie Policy, if available.",
        ),
        paragraph(
          "Users are responsible for any third-party Personal Data obtained, published or shared through this Application and confirm that they have the third party's consent to provide the Data to the Owner.",
        ),
      ]),
      section(
        "Mode and place of processing the Data",
        [],
        [
          section("Methods of processing", [
            paragraph(
              "The Owner takes appropriate security measures to prevent unauthorized access, disclosure, modification, or unauthorized destruction of the Data.\nThe Data processing is carried out using computers and/or IT enabled tools, following organizational procedures and modes strictly related to the purposes indicated. In addition to the Owner, in some cases, the Data may be accessible to certain types of persons in charge, involved with the operation of this Application (administration, sales, marketing, legal, system administration) or external parties (such as third-party technical service providers, mail carriers, hosting providers, IT companies, communications agencies) appointed, if necessary, as Data Processors by the Owner. The updated list of these parties may be requested from the Owner at any time.",
            ),
          ]),
          section("Legal basis of processing", [
            paragraph(
              "The Owner may process Personal Data relating to Users if one of the following applies:",
            ),
            bulletList([
              "Users have given their consent for one or more specific purposes. Note: Under some legislations the Owner may be allowed to process Personal Data until the User objects to such processing (“opt-out”), without having to rely on consent or any other of the following legal bases. This, however, does not apply, whenever the processing of Personal Data is subject to European data protection law;",
              "provision of Data is necessary for the performance of an agreement with the User and/or for any pre-contractual obligations thereof;",
              "processing is necessary for compliance with a legal obligation to which the Owner is subject;",
              "processing is related to a task that is carried out in the public interest or in the exercise of official authority vested in the Owner;",
              "processing is necessary for the purposes of the legitimate interests pursued by the Owner or by a third party.",
            ]),
            paragraph(
              "In any case, the Owner will gladly help to clarify the specific legal basis that applies to the processing, and in particular whether the provision of Personal Data is a statutory or contractual requirement, or a requirement necessary to enter into a contract.",
            ),
          ]),
          section("Place", [
            paragraph(
              "The Data is processed at the Owner's operating offices and in any other places where the parties involved in the processing are located.",
            ),
            paragraph(
              "Depending on the User's location, data transfers may involve transferring the User's Data to a country other than their own. To find out more about the place of processing of such transferred Data, Users can check the section containing details about the processing of Personal Data.",
            ),
            paragraph(
              "Users are also entitled to learn about the legal basis of Data transfers to a country outside the European Union or to any international organization governed by public international law or set up by two or more countries, such as the UN, and about the security measures taken by the Owner to safeguard their Data.",
            ),
            paragraph(
              "If any such transfer takes place, Users can find out more by checking the relevant sections of this document or inquire with the Owner using the information provided in the contact section.",
            ),
          ]),
          section("Retention time", [
            paragraph(
              "Personal Data shall be processed and stored for as long as required by the purpose they have been collected for.",
            ),
            paragraph("Therefore:"),
            bulletList([
              "Personal Data collected for purposes related to the performance of a contract between the Owner and the User shall be retained until such contract has been fully performed.",
              "Personal Data collected for the purposes of the Owner’s legitimate interests shall be retained as long as needed to fulfill such purposes. Users may find specific information regarding the legitimate interests pursued by the Owner within the relevant sections of this document or by contacting the Owner.",
            ]),
            paragraph(
              "The Owner may be allowed to retain Personal Data for a longer period whenever the User has given consent to such processing, as long as such consent is not withdrawn. Furthermore, the Owner may be obliged to retain Personal Data for a longer period whenever required to do so for the performance of a legal obligation or upon order of an authority.",
            ),
            paragraph(
              "Once the retention period expires, Personal Data shall be deleted. Therefore, the right of access, the right to erasure, the right to rectification and the right to data portability cannot be enforced after expiration of the retention period.",
            ),
          ]),
        ],
      ),
      section("The purposes of processing", [
        paragraph(
          "The Data concerning the User is collected to allow the Owner to provide its Service, comply with its legal obligations, respond to enforcement requests, protect its rights and interests (or those of its Users or third parties), detect any malicious or fraudulent activity, as well as the following:\nAccess to third-party accounts, Contacting the User, Hosting and backend infrastructure, Handling payments and Registration and authentication.",
        ),
        paragraph(
          "For specific information about the Personal Data used for each purpose, the User may refer to the section “Detailed information on the processing of Personal Data”.",
        ),
      ]),
      section(
        "Google API Services User Data Policy",
        [
          paragraph(
            "Our app complies with the Google API Services User Data Policy, including the Limited Use requirements. We understand the importance of protecting user data and have implemented measures to ensure compliance with the policy. We only use user data for the purposes outlined in our privacy policy and do not share or sell user data to third parties. By using our app, you acknowledge and agree to our compliance with the Google API Services User Data Policy.",
          ),
          paragraph(
            "Google Sheets: We allow you to get data and update your Spreadsheet.",
          ),
          paragraph(
            "Google Calendar: We read the list of events on your calendar to avoid overbooking. Also, we add events to your Calendar when a customer book an appointment.",
          ),
        ],
        [
          section("Google Workspace APIs usage", [
            paragraph(
              "When this Application connects to Google Workspace products such as Google Sheets or Google Calendar, it uses Google Workspace APIs only to provide, maintain, and operate the specific features authorized by the User. We do not use Google Workspace data for advertising, marketing, user profiling, general service analytics, or to develop, train, refine, or improve generalized or non-personalized artificial intelligence (AI) or machine learning (ML) models.",
            ),
            paragraph(
              "Google Workspace data is accessed and processed only as needed to deliver the User-requested workflow, integration, synchronization, or automation. We do not sell Google Workspace data, and we do not share it with third parties except where necessary to provide the Service, comply with applicable law, protect rights and security, or as otherwise directed by the User.",
            ),
            paragraph(
              "this Application’s use and transfer of information received from Google APIs to any other app will adhere to Google API Services User Data Policy , including the Limited Use requirements.",
            ),
          ]),
        ],
      ),
      section("Meta Platform & WhatsApp Data Compliance", [
        paragraph(
          `${party.brand} adheres strictly to the Meta Platform Terms and Developer Policies. When users connect their Facebook Pages, Instagram Accounts, or WhatsApp Business Accounts via ${party.brand}, we only access and process data necessary for providing automated messaging, inbox management, and analytics services as authorized by the account administrator. Users may request data deletion at any time by contacting ${party.email}.`,
        ),
      ]),
      section(
        "Facebook permissions asked by this Application",
        [
          paragraph(
            "this Application may ask for some Facebook permissions allowing it to perform actions with the User's Facebook account and to retrieve information, including Personal Data, from it. This service allows this Application to connect with the User's account on the Facebook social network, provided by Facebook Inc.",
          ),
          paragraph(
            "For more information about the following permissions, refer to the Facebook permissions documentation and to the Facebook privacy policy.",
          ),
          paragraph("The permissions asked are the following:"),
        ],
        [
          section("Basic information", [
            paragraph(
              "By default, this includes certain User’s Data such as id, name, picture, gender, and their locale. Certain connections of the User, such as the Friends, are also available. If the User has made more of their Data public, more information will be available.",
            ),
          ]),
          section("About Me", [
            paragraph(
              "Provides access to the 'About Me' section of the profile.",
            ),
          ]),
          section("Business Management API", [
            paragraph("Read and write with Business Management API."),
          ]),
          section("Contact email", [
            paragraph("Access the User's contact email address."),
          ]),
          section("Instagram basic", [
            paragraph(
              "Allows reading an Instagram account profile information and media.",
            ),
          ]),
          section("Instagram manage comments", [
            paragraph(
              "Allows the creation, deletion and hiding of comments on behalf of the Instagram account linked to a Page. Also allows reading and responding to public media and comments that a business has been photo tagged in or @mentioned in.",
            ),
          ]),
          section("Manage Pages", [
            paragraph(
              "Enables the application to retrieve access_tokens for Pages and Applications that the User administrates.",
            ),
          ]),
          section("Managing Page Advertisements", [
            paragraph(
              "Allows managing advertisements associated with the Page.",
            ),
          ]),
          section("Page Messaging", [
            paragraph("Send and receive messages through a Facebook Page."),
          ]),
          section("Pages manage engagement", [
            paragraph(
              "Allows creating, editing and deleting comments posted on the page.",
            ),
          ]),
          section("Pages manage metadata", [
            paragraph(
              "Allows subscribing and receiving webhooks about activity on the Page, and updating settings on the Page.",
            ),
          ]),
          section("Pages manage posts", [
            paragraph(
              "Allows the creation, editing and deletion of the User’s Page posts.",
            ),
          ]),
          section("Pages read engagement", [
            paragraph(
              "Provides access to content (posts, photos, videos, events) posted by the Page, access to followers data (including name, PSID), and profile picture, and access to metadata and other insights about the Page.",
            ),
          ]),
          section("Pages User locale", [
            paragraph(
              "Provides access to the User’s locale through the connected Page.",
            ),
          ]),
          section("Pages User timezone", [
            paragraph(
              "Grants access to a User’s time zone through the connected Page.",
            ),
          ]),
          section("Show List of Managed Pages", [
            paragraph(
              "Provides the access to show the list of the Pages that the User manages.",
            ),
          ]),
        ],
      ),
      section(
        "Detailed information on the processing of Personal Data",
        [
          paragraph(
            "Personal Data is collected for the following purposes and using the following services:",
          ),
        ],
        [
          section(
            "Access to third-party accounts",
            [
              paragraph(
                "This type of service allows this Application to access Data from your account on a third-party service and perform actions with it.",
              ),
              paragraph(
                "These services are not activated automatically, but require explicit authorization by the User.",
              ),
            ],
            [
              section("Facebook account access (Facebook, Inc.)", [
                paragraph(
                  "This service allows this Application to connect with the User's account on the Facebook social network, provided by Facebook, Inc.\nPermissions asked: About Me; Business Management API; Contact email; Instagram basic; Instagram manage comments; Manage Pages; Managing Page Advertisements; Page Messaging; Pages manage engagement; Pages manage metadata; Pages manage posts; Pages read engagement; Pages User locale; Pages User timezone; Show List of Managed Pages.\nPlace of processing: United States – Privacy Policy.",
                ),
                paragraph(
                  "Category of personal information collected according to CCPA: identifiers; internet information; inferred information.",
                ),
              ]),
            ],
          ),
          section(
            "Contacting the User",
            [],
            [
              section(`Mailing list or newsletter (${party.brand})`, [
                paragraph(
                  "By registering on the mailing list or for the newsletter, the User’s email address will be added to the contact list of those who may receive email messages containing information of commercial or promotional nature concerning this Application. Your email address might also be added to this list as a result of signing up to this Application or after making a purchase.\nPersonal Data processed: email address; first name; last name; phone number; Usage Data.",
                ),
                paragraph(
                  "Category of personal information collected according to CCPA: identifiers; internet information.",
                ),
              ]),
            ],
          ),
          section("Handling payments", [
            paragraph(
              "Unless otherwise specified, this Application processes any payments by credit card, bank transfer or other means via external payment service providers. In general and unless where otherwise stated, Users are requested to provide their payment details and personal information directly to such payment service providers. this Application isn't involved in the collection and processing of such information: instead, it will only receive a notification by the relevant payment service provider as to whether payment has been successfully completed.",
            ),
          ]),
          section(
            "Hosting and backend infrastructure",
            [
              paragraph(
                "This type of service has the purpose of hosting Data and files that enable this Application to run and be distributed, as well as providing the infrastructure required to operate specific features or parts of this Application.\nSome of the services listed below may operate through geographically distributed infrastructure, making it difficult to determine the exact location where Personal Data are stored.",
              ),
            ],
            [
              section("Cloudflare R2 (Cloudflare, Inc.)", [
                paragraph(
                  "Cloudflare R2 is an object storage service provided by Cloudflare, Inc., used to store files and other application data.\nPersonal Data processed: various types of Data as specified in the privacy policy of the service.\nPlace of processing: United States and other locations where Cloudflare operates its infrastructure – Privacy Policy.\nCategory of personal information collected according to CCPA: internet information.",
                ),
              ]),
              section("Hetzner Cloud (Hetzner Online GmbH)", [
                paragraph(
                  "Hetzner Cloud is an infrastructure hosting service provided by Hetzner Online GmbH, used to host application servers, databases, and backend services.\nPersonal Data processed: various types of Data as specified in the privacy policy of the service.\nPlace of processing: Germany – Privacy Policy.\nCategory of personal information collected according to CCPA: internet information.",
                ),
              ]),
            ],
          ),
          section(
            "Registration and authentication",
            [
              paragraph(
                "By registering or authenticating, Users allow this Application to identify them and give them access to dedicated services.",
              ),
              paragraph(
                "Depending on what is described below, third parties may provide registration and authentication services. In this case, this Application will be able to access some Data, stored by these third-party services, for registration or identification purposes.",
              ),
              paragraph(
                "Some of the services listed below may also collect Personal Data for targeting and profiling purposes; to find out more, please refer to the description of each service.",
              ),
            ],
            [
              section("Google OAuth (Google Ireland Limited)", [
                paragraph(
                  "Google OAuth is a registration and authentication service provided by Google Ireland Limited and is connected to the Google network.\nPersonal Data processed: various types of Data as specified in the privacy policy of the service.\nPlace of processing: Ireland – Privacy Policy.",
                ),
                paragraph(
                  "Category of personal information collected according to CCPA: internet information.",
                ),
              ]),
              section("Facebook Authentication (Facebook Ireland Ltd)", [
                paragraph(
                  "Facebook Authentication is a registration and authentication service provided by Facebook Ireland Ltd and is connected to the Facebook social network.\nPersonal Data processed: Tracker; various types of Data as specified in the privacy policy of the service.\nPlace of processing: Ireland – Privacy Policy.",
                ),
                paragraph(
                  "Category of personal information collected according to CCPA: internet information.",
                ),
              ]),
              section("Facebook Oauth", [
                paragraph(
                  "Facebook Oauth is a registration and authentication service provided by Facebook, Inc. or by Facebook Ireland Ltd, depending on the location this Application is accessed from, and is connected to the Facebook social network.\nPersonal Data processed: Tracker; various types of Data.\nPlace of processing: United States – Privacy Policy; Ireland – Privacy Policy.",
                ),
                paragraph(
                  "Category of personal information collected according to CCPA: internet information.",
                ),
              ]),
            ],
          ),
        ],
      ),
      section(
        "The rights of Users",
        [
          paragraph(
            "Users may exercise certain rights regarding their Data processed by the Owner.",
          ),
          paragraph("In particular, Users have the right to do the following:"),
          bulletList([
            "Withdraw their consent at any time. Users have the right to withdraw consent where they have previously given their consent to the processing of their Personal Data.",
            "Object to processing of their Data. Users have the right to object to the processing of their Data if the processing is carried out on a legal basis other than consent. Further details are provided in the dedicated section below.",
            "Access their Data. Users have the right to learn if Data is being processed by the Owner, obtain disclosure regarding certain aspects of the processing and obtain a copy of the Data undergoing processing.",
            "Verify and seek rectification. Users have the right to verify the accuracy of their Data and ask for it to be updated or corrected.",
            "Restrict the processing of their Data. Users have the right, under certain circumstances, to restrict the processing of their Data. In this case, the Owner will not process their Data for any purpose other than storing it.",
            "Have their Personal Data deleted or otherwise removed. Users have the right, under certain circumstances, to obtain the erasure of their Data from the Owner.",
            "Receive their Data and have it transferred to another controller. Users have the right to receive their Data in a structured, commonly used and machine readable format and, if technically feasible, to have it transmitted to another controller without any hindrance. This provision is applicable provided that the Data is processed by automated means and that the processing is based on the User's consent, on a contract which the User is part of or on pre-contractual obligations thereof.",
            "Lodge a complaint. Users have the right to bring a claim before their competent data protection authority.",
          ]),
        ],
        [
          section("Details about the right to object to processing", [
            paragraph(
              "Where Personal Data is processed for a public interest, in the exercise of an official authority vested in the Owner or for the purposes of the legitimate interests pursued by the Owner, Users may object to such processing by providing a ground related to their particular situation to justify the objection.",
            ),
            paragraph(
              "Users must know that, however, should their Personal Data be processed for direct marketing purposes, they can object to that processing at any time without providing any justification. To learn, whether the Owner is processing Personal Data for direct marketing purposes, Users may refer to the relevant sections of this document.",
            ),
          ]),
          section("How to exercise these rights", [
            paragraph(
              "Any requests to exercise User rights can be directed to the Owner through the contact details provided in this document. These requests can be exercised free of charge and will be addressed by the Owner as early as possible and always within one month.",
            ),
          ]),
        ],
      ),
      section("Cookie Policy", [
        paragraph(
          `this Application uses Trackers. To learn more, the User may consult the Cookie Policy${cookieLink}.`,
        ),
      ]),
      section(
        "Additional information about Data collection and processing",
        [],
        [
          section("Legal action", [
            paragraph(
              "The User's Personal Data may be used for legal purposes by the Owner in Court or in the stages leading to possible legal action arising from improper use of this Application or the related Services.\nThe User declares to be aware that the Owner may be required to reveal personal data upon request of public authorities.",
            ),
          ]),
          section("Additional information about User's Personal Data", [
            paragraph(
              "In addition to the information contained in this privacy policy, this Application may provide the User with additional and contextual information concerning particular Services or the collection and processing of Personal Data upon request.",
            ),
          ]),
          section("System logs and maintenance", [
            paragraph(
              "For operation and maintenance purposes, this Application and any third-party services may collect files that record interaction with this Application (System logs) use other Personal Data (such as the IP Address) for this purpose.",
            ),
          ]),
          section("Data shared with third-party tools", [
            paragraph(
              "Our app doesn't auto-share user data to other third-party tools without the user's consent. The user has full control over their data. The user is responsible for deciding what data the user wants to share with third-party tools and when they want to share it. For example, our platform is integrated with many third-party tools like AI models. The user is responsible for including his own data to be shared with the AI model as a prompt. Our platform allows the user to send data to any other system using API and External requests, but the user is responsible for implementing and sending the data using API.",
            ),
          ]),
          section("Information not contained in this policy", [
            paragraph(
              "More details concerning the collection or processing of Personal Data may be requested from the Owner at any time. Please see the contact information at the beginning of this document.",
            ),
          ]),
          section("How “Do Not Track” requests are handled", [
            paragraph(
              "this Application does not support “Do Not Track” requests.\nTo determine whether any of the third-party services it uses honor the “Do Not Track” requests, please read their privacy policies.",
            ),
          ]),
          section("Changes to this privacy policy", [
            paragraph(
              "The Owner reserves the right to make changes to this privacy policy at any time by notifying its Users on this page and possibly within this Application and/or - as far as technically and legally feasible - sending a notice to Users via any contact information available to the Owner. It is strongly recommended to check this page often, referring to the date of the last modification listed at the top.",
            ),
            paragraph(
              "Should the changes affect processing activities performed on the basis of the User’s consent, the Owner shall collect new consent from the User, where required.",
            ),
          ]),
        ],
      ),
      section(
        "Information for Californian consumers",
        [
          paragraph(
            "This part of the document integrates with and supplements the information contained in the rest of the privacy policy and is provided by the business running this Application and, if the case may be, its parent, subsidiaries and affiliates (for the purposes of this section referred to collectively as “we”, “us”, “our”).",
          ),
          paragraph(
            'The provisions contained in this section apply to all Users who are consumers residing in the state of California, United States of America, according to "The California Consumer Privacy Act of 2018" (Users are referred to below, simply as “you”, “your”, “yours”), and, for such consumers, these provisions supersede any other possibly divergent or conflicting provisions contained in the privacy policy.',
          ),
          paragraph(
            "This part of the document uses the term “personal information” as it is defined in The California Consumer Privacy Act (CCPA).",
          ),
        ],
        [
          section(
            "Categories of personal information collected or disclosed",
            [
              paragraph(
                "In this section we summarize the categories of personal information that we've collected or disclosed and the purposes thereof. You can read about these activities in detail in the section titled “Detailed information on the processing of Personal Data” within this document.",
              ),
            ],
            [
              section(
                "Information we collect: the categories of personal information we collect",
                [
                  paragraph(
                    "We have collected the following categories of personal information about you: identifiers, commercial information, internet information and inferred information.",
                  ),
                  paragraph(
                    "We will not collect additional categories of personal information without notifying you.",
                  ),
                ],
              ),
              section(
                "How we collect information: what are the sources of the personal information we collect?",
                [
                  paragraph(
                    "We collect the above mentioned categories of personal information, either directly or indirectly, from you when you use of this Application.",
                  ),
                  paragraph(
                    "For example, you directly provide your personal information when you submit requests via any forms on this Application. You also provide personal information indirectly when you navigate this Application, as personal information about you is automatically observed and collected.\nFinally, we may collect your personal information from third parties that work with us in connection with the Service or with the functioning this Application and features thereof.",
                  ),
                ],
              ),
              section(
                "How we use the information we collect: sharing and disclosing of your personal information with third parties for a business purpose",
                [
                  paragraph(
                    "We may disclose the personal information we collect about you to a third party for business purposes.\nIn this case, we enter a written agreement with such third party that requires the recipient to both keep the personal information confidential and not use it for any purpose(s) other than those necessary for the performance of the agreement.",
                  ),
                  paragraph(
                    "We may also disclose your personal information to third parties when you explicitly ask or authorize us to do so, in order to provide you with our Service.",
                  ),
                  paragraph(
                    "To find out more about the purposes of processing, please refer to the relevant section of this document.",
                  ),
                ],
              ),
              section(
                "What are the purposes for which we use your personal information?",
                [
                  paragraph(
                    "We may use your personal information to allow the operational functioning this Application and features thereof (“business purposes”). In such cases, your personal information will be processed in a fashion necessary and proportionate to the business purpose for which it was collected, and strictly within the limits of compatible operational purposes.",
                  ),
                  paragraph(
                    "We may also use your personal information for other reasons such as for commercial purposes (as indicated within the section “Detailed information on the processing of Personal Data” within this document), as well as for complying with the law and defending our rights before the competent authorities where our rights and interests are threatened or we suffer an actual damage.",
                  ),
                  paragraph(
                    "We will not use your personal information for different, unrelated, or incompatible purposes without notifying you.",
                  ),
                ],
              ),
            ],
          ),
          section(
            "Your California privacy rights and how to exercise them",
            [],
            [
              section("The right to know and to portability", [
                paragraph(
                  "You have the right to request that we disclose to you:",
                ),
                bulletList([
                  "the categories and sources of the personal information that we collect about you, the purposes for which we use your information and with whom such information is shared;",
                  "in case of disclosure for a business purpose, a list where we disclose:",
                  "for disclosures for a business purpose, the personal information categories obtained by each category of recipient.",
                ]),
                paragraph(
                  "The disclosure described above will be limited to the personal information collected or used over the past 12 months.",
                ),
                paragraph(
                  'If we deliver our response electronically, the information enclosed will be "portable", i.e. delivered in an easily usable format to enable you to transmit the information to another entity without hindrance – provided that this is technically feasible.',
                ),
              ]),
              section(
                "The right to request the deletion of your personal information",
                [
                  paragraph(
                    "You have the right to request that we delete any of your personal information, subject to exceptions set forth by the law (such as, including but not limited to, where the information is used to identify and repair errors on this Application, to detect security incidents and protect against fraudulent or illegal activities, to exercise certain rights etc.).",
                  ),
                  paragraph(
                    "If no legal exception applies, as a result of exercising your right, we will delete your personal information and direct any of our service providers to do so.",
                  ),
                ],
              ),
              section("How to exercise your rights", [
                paragraph(
                  "To exercise the rights described above, you need to submit your verifiable request to us by contacting us via the details provided in this document.",
                ),
                paragraph(
                  "For us to respond to your request, it’s necessary that we know who you are. Therefore, you can only exercise the above rights by making a verifiable request which must:",
                ),
                bulletList([
                  "provide sufficient information that allows us to reasonably verify you are the person about whom we collected personal information or an authorized representative;",
                  "describe your request with sufficient detail that allows us to properly understand, evaluate, and respond to it.",
                ]),
                paragraph(
                  "We will not respond to any request if we are unable to verify your identity and therefore confirm the personal information in our possession actually relates to you.",
                ),
                paragraph(
                  "If you cannot personally submit a verifiable request, you can authorize a person registered with the California Secretary of State to act on your behalf.",
                ),
                paragraph(
                  "If you are an adult, you can make a verifiable request on behalf of a minor under your parental authority.",
                ),
                paragraph(
                  "You can submit a maximum number of 2 requests over a period of 12 months.",
                ),
              ]),
              section("How and when we are expected to handle your request", [
                paragraph(
                  "We will confirm receipt of your verifiable request within 10 days and provide information about how we will process your request.",
                ),
                paragraph(
                  "We will respond to your request within 45 days of its receipt. Should we need more time, we will explain to you the reasons why, and how much more time we need. In this regard, please note that we may take up to 90 days to fulfill your request.",
                ),
                paragraph(
                  "Our disclosure(s) will cover the preceding 12 month period.",
                ),
                paragraph(
                  "Should we deny your request, we will explain you the reasons behind our denial.",
                ),
                paragraph(
                  "We do not charge a fee to process or respond to your verifiable request unless such request is manifestly unfounded or excessive. In such cases, we may charge a reasonable fee, or refuse to act on the request. In either case, we will communicate our choices and explain the reasons behind it.",
                ),
              ]),
            ],
          ),
        ],
      ),
      section(
        "Information for Users residing in Brazil",
        [
          paragraph(
            'This part of the document integrates with and supplements the information contained in the rest of the privacy policy and is provided by the entity running this Application and, if the case may be, its parent, subsidiaries and affiliates (for the purposes of this section referred to collectively as “we”, “us”, “our”).\nThe provisions contained in this section apply to all Users who reside in Brazil, according to the "Lei Geral de Proteção de Dados" (Users are referred to below, simply as “you”, “your”, “yours”). For such Users, these provisions supersede any other possibly divergent or conflicting provisions contained in the privacy policy.\nThis part of the document uses the term “personal information” as it is defined in the Lei Geral de Proteção de Dados (LGPD).',
          ),
        ],
        [
          section("The grounds on which we process your personal information", [
            paragraph(
              "We can process your personal information solely if we have a legal basis for such processing. Legal bases are as follows:",
            ),
            bulletList([
              "your consent to the relevant processing activities;",
              "compliance with a legal or regulatory obligation that lies with us;",
              "the carrying out of public policies provided in laws or regulations or based on contracts, agreements and similar legal instruments;",
              "studies conducted by research entities, preferably carried out on anonymized personal information;",
              "the carrying out of a contract and its preliminary procedures, in cases where you are a party to said contract;",
              "the exercising of our rights in judicial, administrative or arbitration procedures;",
              "protection or physical safety of yourself or a third party;",
              "the protection of health – in procedures carried out by health entities or professionals;",
              "our legitimate interests, provided that your fundamental rights and liberties do not prevail over such interests; and",
              "credit protection.",
            ]),
            paragraph(
              "To find out more about the legal bases, you can contact us at any time using the contact details provided in this document.",
            ),
          ]),
          section("Categories of personal information processed", [
            paragraph(
              "To find out what categories of your personal information are processed, you can read the section titled “Detailed information on the processing of Personal Data” within this document.",
            ),
          ]),
          section("Why we process your personal information", [
            paragraph(
              "To find out why we process your personal information, you can read the sections titled “Detailed information on the processing of Personal Data” and “The purposes of processing” within this document.",
            ),
          ]),
          section(
            "Your Brazilian privacy rights, how to file a request and our response to your requests",
            [],
            [
              section("Your Brazilian privacy rights", [
                paragraph("You have the right to:"),
                bulletList([
                  "obtain confirmation of the existence of processing activities on your personal information;",
                  "access to your personal information;",
                  "have incomplete, inaccurate or outdated personal information rectified;",
                  "obtain the anonymization, blocking or elimination of your unnecessary or excessive personal information, or of information that is not being processed in compliance with the LGPD;",
                  "obtain information on the possibility to provide or deny your consent and the consequences thereof;",
                  "obtain information about the third parties with whom we share your personal information;",
                  "obtain, upon your express request, the portability of your personal information (except for anonymized information) to another service or product provider, provided that our commercial and industrial secrets are safeguarded;",
                  "obtain the deletion of your personal information being processed if the processing was based upon your consent, unless one or more exceptions provided for in art. 16 of the LGPD apply;",
                  "revoke your consent at any time;",
                  "lodge a complaint related to your personal information with the ANPD (the National Data Protection Authority) or with consumer protection bodies;",
                  "oppose a processing activity in cases where the processing is not carried out in compliance with the provisions of the law;",
                  "request clear and adequate information regarding the criteria and procedures used for an automated decision; and",
                  "request the review of decisions made solely on the basis of the automated processing of your personal information, which affect your interests. These include decisions to define your personal, professional, consumer and credit profile, or aspects of your personality.",
                ]),
                paragraph(
                  "You will never be discriminated against, or otherwise suffer any sort of detriment, if you exercise your rights.",
                ),
              ]),
              section("How to file your request", [
                paragraph(
                  "You can file your express request to exercise your rights free from any charge, at any time, by using the contact details provided in this document, or via your legal representative.",
                ),
              ]),
              section("How and when we will respond to your request", [
                paragraph(
                  "We will strive to promptly respond to your requests.\nIn any case, should it be impossible for us to do so, we’ll make sure to communicate to you the factual or legal reasons that prevent us from immediately, or otherwise ever, complying with your requests. In cases where we are not processing your personal information, we will indicate to you the physical or legal person to whom you should address your requests, if we are in the position to do so.",
                ),
                paragraph(
                  "In the event that you file an access or personal information processing confirmation request, please make sure that you specify whether you’d like your personal information to be delivered in electronic or printed form.\nYou will also need to let us know whether you want us to answer your request immediately, in which case we will answer in a simplified fashion, or if you need a complete disclosure instead.\nIn the latter case, we’ll respond within 15 days from the time of your request, providing you with all the information on the origin of your personal information, confirmation on whether or not records exist, any criteria used for the processing and the purposes of the processing, while safeguarding our commercial and industrial secrets.",
                ),
                paragraph(
                  "In the event that you file a rectification, deletion, anonymization or personal information blocking request, we will make sure to immediately communicate your request to other parties with whom we have shared your personal information in order to enable such third parties to also comply with your request – except in cases where such communication is proven impossible or involves disproportionate effort on our side.",
                ),
              ]),
            ],
          ),
          section(
            "Transfer of personal information outside of Brazil permitted by the law",
            [
              paragraph(
                "We are allowed to transfer your personal information outside of the Brazilian territory in the following cases:",
              ),
              bulletList([
                "when the transfer is necessary for international legal cooperation between public intelligence, investigation and prosecution bodies, according to the legal means provided by the international law;",
                "when the transfer is necessary to protect your life or physical security or those of a third party;",
                "when the transfer is authorized by the ANPD;",
                "when the transfer results from a commitment undertaken in an international cooperation agreement;",
                "when the transfer is necessary for the execution of a public policy or legal attribution of public service;",
                "when the transfer is necessary for compliance with a legal or regulatory obligation, the carrying out of a contract or preliminary procedures related to a contract, or the regular exercise of rights in judicial, administrative or arbitration procedures.",
              ]),
            ],
          ),
        ],
      ),
      section(
        "Definitions and legal references",
        [],
        [
          section("Personal Data (or Data)", [
            paragraph(
              "Any information that directly, indirectly, or in connection with other information , including a personal identification number, allows for the identification or identifiability of a natural person.",
            ),
          ]),
          section("Usage Data", [
            paragraph(
              "Information collected automatically through this Application (or third-party services employed in this Application), which can include: the IP addresses or domain names of the computers utilized by the Users who use of this Application, the URI addresses (Uniform Resource Identifier), the time of the request, the method utilized to submit the request to the server, the size of the file received in response, the numerical code indicating the status of the server's answer (successful outcome, error, etc.), the country of origin, the features of the browser and the operating system utilized by the User, the various time details per visit (e.g., the time spent on each page within the Application) and the details about the path followed within the Application with special reference to the sequence of pages visited, and other parameters about the device operating system and/or the User's IT environment.",
            ),
          ]),
          section("User", [
            paragraph(
              "The individual using this Application who, unless otherwise specified, coincides with the Data Subject.",
            ),
          ]),
          section("Data Subject", [
            paragraph("The natural person to whom the Personal Data refers."),
          ]),
          section("Data Processor (or Data Supervisor)", [
            paragraph(
              "The natural or legal person, public authority, agency or other body which processes Personal Data on behalf of the Controller, as described in this privacy policy.",
            ),
          ]),
          section("Data Controller (or Owner)", [
            paragraph(
              "The natural or legal person, public authority, agency or other body which, alone or jointly with others, determines the purposes and means of the processing of Personal Data, including the security measures concerning the operation and use of this Application. The Data Controller, unless otherwise specified, is the Owner of this Application.",
            ),
          ]),
          section(`${party.brand} (or this Application)`, [
            paragraph(
              "The means by which the Personal Data of the User is collected and processed.",
            ),
          ]),
          section("Service", [
            paragraph(
              "The service provided by this Application as described in the relative terms (if available) and on this site/application.",
            ),
          ]),
          section("European Union (or EU)", [
            paragraph(
              "Unless otherwise specified, all references made within this document to the European Union include all current member states to the European Union and the European Economic Area.",
            ),
          ]),
          section("Cookie", [
            paragraph(
              "Cookies are Trackers consisting of small sets of data stored in the User's browser.",
            ),
          ]),
          section("Tracker", [
            paragraph(
              "Tracker indicates any technology - e.g Cookies, unique identifiers, web beacons, embedded scripts, e-tags and fingerprinting - that enables the tracking of Users, for example by accessing or storing information on the User’s device.",
            ),
          ]),
          section("Legal information", [
            paragraph(
              "This privacy statement has been prepared based on provisions of multiple legislations, including Art. 13/14 of Regulation (EU) 2016/679 (General Data Protection Regulation).\nThis privacy policy relates solely to this Application, if not stated otherwise within this document.",
            ),
          ]),
        ],
      ),
    ],
  }
}
