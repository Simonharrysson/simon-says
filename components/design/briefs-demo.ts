import type { BriefsPanelProps } from "@/components/views/BriefsPanel";

// Fictional briefs for the /design Översikt (an advisory firm and its customers). No real company,
// person or content: the same invented world as scripts/lib/briefs-fixtures.ts.

export const demoBriefs: Omit<BriefsPanelProps, "orgId"> = {
  "briefs": [
    {
      "subject": "Bergvik Cykel",
      "description": "Cykelverkstad i Nacka",
      "brief": "Du är rådgivare sedan juli, en timme i månaden för 600 kr per tillfälle. Verkstaden har fyra anställda och säljer även begagnade cyklar, och fokus i höst är lagret och marginalen på reservdelar. Lagret är räknat till ca 240 000 kr med mycket gamla delar.",
      "urgency": "overdue",
      "next": {
        "kind": "promise",
        "text": "Skicka mallen för lagerinventering som du lovade",
        "source": {
          "id": "a4",
          "date": "2026-10-07",
          "source": "import"
        }
      },
      "watch": [
        {
          "kind": "rhythm",
          "text": "Ni brukar ses första veckan varje månad, senast 7 okt – novembermötet saknas",
          "source": {
            "id": "a4",
            "date": "2026-10-07",
            "source": "import"
          }
        },
        {
          "kind": "decision",
          "text": "Rea på gamla delar diskuterades, inget beslut ännu",
          "source": {
            "id": "a4",
            "date": "2026-10-07",
            "source": "import"
          }
        },
        {
          "kind": "parked",
          "text": "En andra mekaniker är parkerad till februari",
          "source": {
            "id": "a4",
            "date": "2026-10-07",
            "source": "import"
          }
        }
      ],
      "meetings": [
        "a1",
        "a2",
        "a3",
        "a4"
      ]
    },
    {
      "subject": "Skatteverket",
      "description": "Momsregistrering för Lindgren Rådgivning",
      "brief": "Du väntar på besked från Skatteverket om momsregistreringen för Lindgren Rådgivning. Handläggaren lovade den 20 okt besked inom sex veckor, och den tiden går ut i dag.",
      "urgency": "soon",
      "next": {
        "kind": "promise",
        "text": "Ring Skatteverket och ange ärendenummer 2026-4471 om inget besked kommit",
        "source": {
          "id": "s1",
          "date": "2026-10-20",
          "source": "import"
        }
      },
      "watch": [],
      "meetings": [
        "s1"
      ]
    },
    {
      "subject": "Tallbo Sport",
      "description": "Svenskt sportmärke, gym och kläder",
      "brief": "Du hjälper Tallbo med en lojalitetsapp för gymmedlemmarna sedan september. De har 12 gym i Mellansverige och en pilot på två gym planeras under våren. Demon 20 okt gick bra och nu behöver Sara ett skriftligt erbjudande.",
      "urgency": "soon",
      "next": {
        "kind": "deadline",
        "text": "Skicka ett skriftligt erbjudande till Sara senast 12 dec, så det kommer med i budgeten",
        "source": {
          "id": "00000000-0000-4000-8000-000000000374",
          "date": "2026-11-03",
          "source": "simonsays"
        }
      },
      "watch": [
        {
          "kind": "money",
          "text": "Pris per användare är öppet; Sara antydde 15–25 kr per användare och månad",
          "source": {
            "id": "00000000-0000-4000-8000-000000000374",
            "date": "2026-11-03",
            "source": "simonsays"
          }
        },
        {
          "kind": "plan",
          "text": "Pilot på två gym under våren, datum inte satt",
          "source": {
            "id": "t1",
            "date": "2026-09-15",
            "source": "import"
          }
        },
        {
          "kind": "parked",
          "text": "Integration med webshoppen är parkerad till våren 2027",
          "source": {
            "id": "00000000-0000-4000-8000-000000000374",
            "date": "2026-11-03",
            "source": "simonsays"
          }
        }
      ],
      "meetings": [
        "t1",
        "00000000-0000-4000-8000-000000000374"
      ]
    }
  ],
  "details": [
    {
      "meetings": [
        {
          "id": "a4",
          "date": "2026-10-07",
          "source": "import",
          "label": "Bergvik Cykel oktober",
          "decisions": [],
          "tasks": [
            {
              "text": "Skicka en mall för lagerinventering",
              "owner": "Maja Lindgren",
              "done": false
            }
          ]
        },
        {
          "id": "a3",
          "date": "2026-09-09",
          "source": "import",
          "label": "Bergvik Cykel september",
          "decisions": [],
          "tasks": []
        },
        {
          "id": "a2",
          "date": "2026-08-12",
          "source": "import",
          "label": "Bergvik Cykel augusti",
          "decisions": [
            "Höja priset på slangar och däck med 10 % från 1 september"
          ],
          "tasks": [
            {
              "text": "Ta fram en enkel prislista för reservdelar",
              "owner": "Maja Lindgren",
              "done": true
            }
          ]
        },
        {
          "id": "a1",
          "date": "2026-07-08",
          "source": "import",
          "label": "Bergvik Cykel – uppstart",
          "decisions": [],
          "tasks": []
        }
      ]
    },
    {
      "meetings": [
        {
          "id": "s1",
          "date": "2026-10-20",
          "source": "import",
          "label": "Samtal Skatteverket",
          "decisions": [],
          "tasks": []
        }
      ]
    },
    {
      "meetings": [
        {
          "id": "00000000-0000-4000-8000-000000000374",
          "date": "2026-11-03",
          "source": "simonsays",
          "label": "Tallbo follow-up",
          "decisions": [],
          "tasks": [
            {
              "text": "Skicka skriftligt erbjudande senast 12 december",
              "owner": "Maja Lindgren",
              "done": false
            }
          ]
        },
        {
          "id": "t1",
          "date": "2026-09-15",
          "source": "import",
          "label": "Tallbo Sport intro",
          "decisions": [
            "Pilot på två gym under våren"
          ],
          "tasks": [
            {
              "text": "Boka en demo med Saras team",
              "owner": "Maja Lindgren",
              "done": true
            }
          ]
        }
      ]
    }
  ],
  "stale": false,
  "generatedAt": "2026-11-24T08:00:00Z"
};
