import { contactDetails, hostedLink, type LegalParty } from "./party"
import { bulletList, type LegalDocumentBody, paragraph, section } from "./types"

export const buildCookiePolicy = (party: LegalParty): LegalDocumentBody => {
  const privacyLink = hostedLink(party, "privacy")

  return {
    intro: [
      paragraph(
        "This document informs Users about the technologies that help this Application to achieve the purposes described below. Such technologies allow the Owner to access and store information (for example by using a Cookie) or use resources (for example by running a script) on a User’s device as they interact with this Application.",
      ),
      paragraph(
        'For simplicity, all such technologies are defined as "Trackers" within this document – unless there is a reason to differentiate.',
      ),
      paragraph(
        "For example, while Cookies can be used on both web and mobile browsers, it would be inaccurate to talk about Cookies in the context of mobile apps as they are a browser-based Tracker. For this reason, within this document, the term Cookies is only used where it is specifically meant to indicate that particular type of Tracker.",
      ),
      paragraph(
        "Some of the purposes for which Trackers are used may also require the User's consent. Whenever consent is given, it can be freely withdrawn at any time following the instructions provided in this document.",
      ),
      paragraph(
        "this Application uses Trackers managed directly by the Owner (so-called “first-party” Trackers) and Trackers that enable services provided by a third-party (so-called “third-party” Trackers). Unless otherwise specified within this document, third-party providers may access the Trackers managed by them.",
      ),
      paragraph(
        "The validity and expiration periods of Cookies and other similar Trackers may vary depending on the lifetime set by the Owner or the relevant provider. Some of them expire upon termination of the User’s browsing session.",
      ),
      paragraph(
        "In addition to what’s specified in the descriptions within each of the categories below, Users may find more precise and updated information regarding lifetime specification as well as any other relevant information – such as the presence of other Trackers - in the linked privacy policies of the respective third-party providers or by contacting the Owner.",
      ),
      paragraph(
        `To find more information dedicated to Californian consumers and their privacy rights, Users may read the privacy policy${privacyLink}.`,
      ),
    ],
    sections: [
      section(
        "Activities strictly necessary for the operation of this Application and delivery of the Service",
        [
          paragraph(
            "this Application uses so-called “technical” Cookies and other similar Trackers to carry out activities that are strictly necessary for the operation or delivery of the Service.",
          ),
        ],
        [
          section("First-party Trackers", [
            paragraph("Storage duration:"),
            paragraph("up to 1 year"),
          ]),
        ],
      ),
      section(
        "Other activities involving the use of Trackers",
        [
          bulletList([
            "Sign-in and security: your session, sign-up invitations and template installation markers, for up to 7 days.",
            "Connecting accounts: the state of a connection that is being authorized, for up to 1 hour.",
            "Preferences: your language, time zone, layout and small choices, until you clear your browser data.",
            "Drafts and work in progress: message drafts and the progress of forms, for up to 7 days.",
            "Webchat and shop: your conversation identifier, saved products and the cart of a shop preview, until you clear your browser data.",
          ]),
          paragraph(
            "Shop pages and booking pages load the Messenger Extensions script provided by Meta Platforms Ireland Limited.",
          ),
          paragraph(
            "Scripts that the Owner adds through its settings may set further Trackers, which the Owner must disclose.",
          ),
        ],
        [
          section(
            "Basic interactions & functionalities",
            [
              paragraph(
                "this Application uses Trackers to enable basic interactions and functionalities, allowing Users to access selected features of the Service and facilitating the User's communication with the Owner.",
              ),
            ],
            [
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
                  ]),
                  section("Facebook Authentication (Facebook Ireland Ltd)", [
                    paragraph(
                      "Facebook Authentication is a registration and authentication service provided by Facebook Ireland Ltd and is connected to the Facebook social network.\nPersonal Data processed: Tracker and various types of Data as specified in the privacy policy of the service.\nPlace of processing: Ireland – Privacy Policy.",
                    ),
                  ]),
                  section("Facebook Oauth", [
                    paragraph(
                      "Facebook Oauth is a registration and authentication service provided by Facebook, Inc. or by Facebook Ireland Ltd, depending on the location this Application is accessed from, and is connected to the Facebook social network.\nPersonal Data processed: Tracker and various types of Data.\nPlace of processing: United States – Privacy Policy; Ireland – Privacy Policy.",
                    ),
                  ]),
                ],
              ),
            ],
          ),
          section(
            "Measurement",
            [],
            [
              section(
                "Facebook Ads conversion tracking (Facebook pixel) (Facebook Ireland Ltd)",
                [
                  paragraph(
                    "On shops whose owner has set one, Facebook Ads conversion tracking (Facebook pixel) is an analytics service provided by Facebook Ireland Ltd that connects data from the Facebook advertising network with actions performed on this Application. The Facebook pixel tracks conversions that can be attributed to ads on Facebook, Instagram and Audience Network.\nPersonal Data processed: Tracker and Usage Data.\nPlace of processing: Ireland – Privacy Policy.",
                  ),
                ],
              ),
            ],
          ),
        ],
      ),
      section(
        "How to manage preferences and provide or withdraw consent",
        [
          paragraph(
            "There are various ways to manage Tracker related preferences and to provide and withdraw consent, where relevant:",
          ),
          paragraph(
            "Users can manage preferences related to Trackers from directly within their own device settings, for example, by preventing the use or storage of Trackers.",
          ),
          paragraph(
            "Additionally, whenever the use of Trackers is based on consent, Users can provide or withdraw such consent by setting their preferences within the cookie notice or by updating such preferences accordingly via the relevant consent-preferences widget, if available.",
          ),
          paragraph(
            "It is also possible, via relevant browser or device features, to delete previously stored Trackers, including those used to remember the User’s initial consent.",
          ),
          paragraph(
            "Other Trackers in the browser’s local memory may be cleared by deleting the browsing history.",
          ),
          paragraph(
            "With regard to any third-party Trackers, Users can manage their preferences and withdraw their consent via the related opt-out link (where provided), by using the means indicated in the third party's privacy policy, or by contacting the third party.",
          ),
        ],
        [
          section("Locating Tracker Settings", [
            paragraph(
              "Users can, for example, find information about how to manage Cookies in the most commonly used browsers at the following addresses:",
            ),
            bulletList([
              "Google Chrome",
              "Mozilla Firefox",
              "Apple Safari",
              "Microsoft Internet Explorer",
              "Microsoft Edge",
              "Brave",
              "Opera",
            ]),
            paragraph(
              "Users may also manage certain categories of Trackers used on mobile apps by opting out through relevant device settings, such as the device advertising settings for mobile devices, or tracking settings in general (Users may open the device settings, view and look for the relevant setting).",
            ),
          ]),
          section("Advertising industry specific opt-outs", [
            paragraph(
              "Notwithstanding the above, Users may follow the instructions provided by YourOnlineChoices (EU), the Network Advertising Initiative (US) and the Digital Advertising Alliance (US), DAAC (Canada), DDAI (Japan) or other similar services. Such initiatives allow Users to select their tracking preferences for most of the advertising tools. The Owner thus recommends that Users make use of these resources in addition to the information provided in this document.",
            ),
            paragraph(
              "The Digital Advertising Alliance offers an application called AppChoices that helps Users to control interest-based advertising on mobile apps.",
            ),
          ]),
        ],
      ),
      section("Owner and Data Controller", [
        bulletList(contactDetails(party, "Contact Email")),
        paragraph(
          "Since the use of third-party Trackers through this Application cannot be fully controlled by the Owner, any specific references to third-party Trackers are to be considered indicative. In order to obtain complete information, Users are kindly requested to consult the privacy policies of the respective third-party services listed in this document.",
        ),
        paragraph(
          "Given the objective complexity surrounding tracking technologies, Users are encouraged to contact the Owner should they wish to receive any further information on the use of such technologies by this Application.",
        ),
      ]),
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
              `The service provided by ${party.brand} as described in the relative terms (if available) and on this site/application.`,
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
            paragraph(`Show the complete Privacy Policy${privacyLink}`),
          ]),
        ],
      ),
    ],
  }
}
