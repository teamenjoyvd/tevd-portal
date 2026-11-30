export const events = {
  'event.roles':           { en: 'Roles',             bg: 'Роли'                           },
  'event.requestRole':     { en: '+ Request a role',  bg: '+ Заяви роля'                   },
  'event.submit':          { en: 'Submit',             bg: 'Изпрати'                        },
  'event.submitting':      { en: 'Submitting…',        bg: 'Изпращане…'                     },
  'event.cancel':          { en: 'Cancel',             bg: 'Откажи'                         },
  'event.signInForRole':   { en: 'Sign in to request a role.', bg: 'Влезте, за да заявите роля.' },
  'event.notePlaceholder': { en: 'Note (optional)…',   bg: 'Бележка (по желание)…'          },

  // slot status labels
  'event.slot.open':        { en: 'Open',              bg: 'Свободна'                        },
  'event.slot.contested':   { en: 'Pending approval',  bg: 'Очаква одобрение'                },
  'event.slot.filled':      { en: 'Filled',            bg: 'Заета'                           },
  'event.slot.yourRequest': { en: 'Your request',      bg: 'Вашата заявка'                   },

  // sign-up cutoff (2608-DEV-749) — the window was never surfaced before
  'event.cutoff.hint':      { en: 'Sign-ups close 1 hour before start', bg: 'Заявките се затварят 1 час преди началото' },
  'event.cutoff.countdown': { en: 'Sign-ups close in {{minutes}}m',     bg: 'Заявките се затварят след {{minutes}} мин' },
  'event.cutoff.closed':    { en: 'Sign-ups closed',                    bg: 'Заявките са затворени'                     },

  // withdrawing from a role you already hold (2608-DEV-749)
  'event.withdrawRoleTitle':   { en: 'Give up this role?', bg: 'Отказ от тази роля?' },
  'event.withdrawRoleDesc':    { en: 'The slot reopens for other members. You stay registered for the event.', bg: 'Ролята се освобождава за други членове. Оставате регистрирани за събитието.' },
  'event.withdrawRoleConfirm': { en: 'Give up role',      bg: 'Откажи ролята'       },

  // profile name gate
  'event.nameRequiredToRequest': { en: 'To request a role, please complete your name in your profile.', bg: 'За да заявите роля, моля попълнете името си в профила.' },
  'event.goToProfile':           { en: 'Go to profile',                                                  bg: 'Към профила'                                                                  },

  // roles page
  'event.rolesPageTitle':   { en: 'Roles',             bg: 'Роли'                            },
  'event.rolesEmpty':       { en: 'No events with roles configured this quarter.', bg: 'Няма събития с конфигурирани роли за това тримесечие.' },

  // roles page — table headers
  'event.roles.col.event':    { en: 'Event',    bg: 'Събитие'  },
  'event.roles.col.when':     { en: 'When',     bg: 'Кога'     },

  // roles page — slot role labels
  'event.roles.label.host':     { en: 'Host',     bg: 'Домакин'   },
  'event.roles.label.speaker':  { en: 'Speaker',  bg: 'Говорител' },
  'event.roles.label.products': { en: 'Products', bg: 'Продукти'  },

  // join page
  'event.join.brandName':          { en: 'TeamEnjoyVD',                                              bg: 'TeamEnjoyVD'                                                    },
  'event.join.linkExpired':        { en: 'This link has expired.',                                   bg: 'Тази връзка е изтекла.'                                         },
  'event.join.linkInvalid':        { en: 'This link is invalid.',                                    bg: 'Тази връзка е невалидна.'                                       },
  'event.join.linkRevoked':        { en: 'This link is no longer active.',                           bg: 'Тази връзка вече не е активна.'                                 },
  'event.join.registerAgainDesc':  { en: 'Please register again to receive a fresh access link.',    bg: 'Моля, регистрирайте се отново, за да получите нова връзка.'      },
  'event.join.registerAgain':      { en: 'Register again',                                           bg: 'Регистрирайте се отново'                                        },
  'event.join.youreJoining':       { en: "You're joining",                                          bg: 'Присъединявате се към'                                          },
  'event.join.hiClick':            { en: 'Hi {name}, click the button below to open the meeting.',   bg: 'Здравейте {name}, натиснете бутона, за да отворите срещата.'      },
  'event.join.hiTap':              { en: 'Hi {name}, tap the button below to open the meeting.',     bg: 'Здравейте {name}, докоснете бутона, за да отворите срещата.'     },
  'event.join.joinMeeting':        { en: 'Join Meeting',                                             bg: 'Присъединете се'                                                },
  'event.join.noMeetingLink':      { en: 'Meeting link not yet available. Check back closer to the event.', bg: 'Връзката към срещата все още не е налична. Проверете по-близо до събитието.' },
  'event.join.linkCancelled':      { en: 'You cancelled your registration for this event.',         bg: 'Отказахте регистрацията си за това събитие.'                    },

  // join page — can't-attend / cancel (T4, 2607-DEV-590)
  'event.join.cantAttend':         { en: "Can't attend?",                                            bg: 'Не можете да присъствате?'                                      },
  'event.join.cancelConfirmTitle': { en: 'Cancel your registration?',                                bg: 'Отказ от регистрацията?'                                        },
  'event.join.cancelConfirmDesc':  { en: "We'll let the person who invited you know you can't make it.", bg: 'Ще уведомим поканилия ви, че не можете да присъствате.'      },
  'event.join.cancelSuccess':      { en: "You're marked as unable to attend. See you next time!",    bg: 'Отбелязани сте като неприсъстващ. До скоро!'                    },
  'event.join.cancelError':        { en: 'Could not cancel. Please try again.',                       bg: 'Отказът не бе успешен. Моля, опитайте отново.'                 },

  // join/components/JoinActions
  'event.join.copyLinkHint':       { en: "If the button above doesn't open, copy this link directly:", bg: 'Ако бутонът не работи, копирайте тази връзка директно:'         },
  'event.join.addToCalendar':      { en: 'Add to calendar',                                          bg: 'Добави в календар'                                              },
  'event.join.googleCalendar':     { en: 'Google Calendar',                                          bg: 'Google Calendar'                                                },
  'event.join.outlook':            { en: 'Outlook',                                                  bg: 'Outlook'                                                        },
  'event.join.downloadIcs':        { en: 'Download .ics (Apple Calendar & others)',                  bg: 'Изтегли .ics (Apple Calendar и др.)'                            },

  // register page
  'event.register.registerToGet':  { en: 'Register to get your access link',                         bg: 'Регистрирайте се за достъп'                                     },
  'event.register.eventEnded':     { en: 'This event has already ended. Registration is closed.',   bg: 'Това събитие вече приключи. Регистрацията е затворена.'         },
  'event.register.linkNoLongerActive': { en: 'This share link is no longer active.',                bg: 'Тази връзка за споделяне вече не е активна.'                     },
  'event.register.full':           { en: 'This event has reached its guest capacity.',               bg: 'Това събитие достигна максималния брой гости.'                   },

  // register — recognised member panel (2608-DEV-708)
  'event.register.signedInAs':      { en: 'Signed in as {name}',        bg: 'Влезли сте като {name}'         },
  'event.register.attendOneTap':    { en: 'Attend this event',          bg: 'Присъствам на събитието'        },
  'event.register.invitedBy':       { en: 'Invited by {name}',          bg: 'Поканени от {name}'             },
  'event.register.attendingAlready': { en: "You're attending this event.", bg: 'Ще присъствате на това събитие.' },
  'event.register.attendError':     { en: 'Could not attend. Please try again.', bg: 'Записването не бе успешно. Моля, опитайте отново.' },

  // register/components/RegisterForm
  'event.register.checkInbox':     { en: 'Check your inbox',                                         bg: 'Проверете пощата си'                                            },
  'event.register.sentLink':       { en: "We've sent your access link. The link expires after the event ends.", bg: 'Изпратихме ви връзка за достъп. Тя изтича след края на събитието.' },
  'event.register.fullName':       { en: 'Full Name',                                                bg: 'Пълно име'                                                      },
  'event.register.yourName':       { en: 'Your name',                                                bg: 'Вашето име'                                                     },
  'event.register.emailAddress':   { en: 'Email Address',                                            bg: 'Имейл адрес'                                                    },
  'event.register.emailPlaceholder': { en: 'you@example.com',                                        bg: 'you@example.com'                                                },
  'event.register.sendingLink':    { en: 'Sending link…',                                            bg: 'Изпращане…'                                                     },
  'event.register.getAccessLink':  { en: 'Get access link',                                          bg: 'Получете връзка за достъп'                                      },
  'event.register.noAccountDesc':  { en: 'No account needed.',                                       bg: 'Не е нужен акаунт.'                                             },
  'event.register.emailDesc':      { en: "We'll email you a personal link to join",                  bg: 'Ще ви изпратим личен линк за присъединяване към'                },

  // roles page quarters and view controls
  'event.roles.view.history': { en: 'History', bg: 'История' },
  'event.roles.history.empty': { en: 'No participation records found.', bg: 'Няма намерени записи за участие.' },
  'event.roles.history.col.name': { en: 'Name', bg: 'Име' },
  'event.roles.history.col.total': { en: 'Total', bg: 'Общо' },
  'event.roles.updating': { en: 'Updating view...', bg: 'Обновяване...' },
  // /roles board (2611-DEV-843)
  'event.roles.year':          { en: 'Year', bg: 'Година' },
  'event.roles.quarter':       { en: 'Quarter', bg: 'Тримесечие' },
  'event.roles.tab.quarter':   { en: 'Schedule', bg: 'График' },
  'event.roles.earlier':       { en: 'Earlier this quarter ({{n}})', bg: 'По-рано това тримесечие ({{n}})' },
  'event.roles.filter.all':    { en: 'All events', bg: 'Всички събития' },
  'event.roles.filter.open':   { en: 'With open slots', bg: 'Със свободни роли' },
  'event.roles.filter.mine':   { en: 'Mine', bg: 'Моите' },
  'event.roles.filterEmpty':   { en: 'Nothing matches this filter.', bg: 'Няма съвпадения за този филтър.' },
  'event.roles.requestSlot':   { en: 'Request {{role}}', bg: 'Заяви {{role}}' },
  'event.roles.requested':     { en: 'Requested', bg: 'Заявено' },
  'event.roles.you':           { en: 'You', bg: 'Вие' },
  // /roles redesign (2611-DEV-875)
  'event.roles.title':             { en: 'Roles', bg: 'Роли' },
  'event.roles.gaps.one':          { en: '{{n}} open slot', bg: '{{n}} свободна роля' },
  'event.roles.gaps.other':        { en: '{{n}} open slots', bg: '{{n}} свободни роли' },
  'event.roles.gapsNone':          { en: 'No open slots', bg: 'Няма свободни роли' },
  'event.roles.inEvents.one':      { en: 'in {{n}} event', bg: 'в {{n}} събитие' },
  'event.roles.inEvents.other':    { en: 'in {{n}} events', bg: 'в {{n}} събития' },
  'event.roles.summaryMine':       { en: '{{n}} yours', bg: '{{n}} ваши' },
  'event.roles.summaryPending':    { en: '{{n}} waiting for approval', bg: '{{n}} чакат одобрение' },
  'event.roles.week':              { en: 'Week {{n}}', bg: 'Седмица {{n}}' },
  'event.roles.thisWeek':          { en: 'This week', bg: 'Тази седмица' },
  'event.roles.allFilled':         { en: 'All filled', bg: 'Всички заети' },
  'event.roles.request':           { en: 'Request', bg: 'Заяви' },
  'event.roles.othersAsked.one':   { en: '1 other member asked for {{role}}. Show who', bg: '1 друг член заяви {{role}}. Покажи кой' },
  'event.roles.othersAsked.other': { en: '{{n}} other members asked for {{role}}. Show who', bg: '{{n}} други членове заявиха {{role}}. Покажи кои' },
  'event.roles.askedTitle.one':    { en: '1 member asked', bg: '1 член заяви' },
  'event.roles.askedTitle.other':  { en: '{{n}} members asked', bg: '{{n}} членове заявиха' },
  'event.roles.plusOthers':        { en: '· +{{n}}', bg: '· +{{n}}' },
  'event.roles.alsoAsked':         { en: 'Also asked', bg: 'Заявиха също' },
  'event.roles.yourRequest':       { en: 'Your request: {{role}}', bg: 'Вашата заявка: {{role}}' },
  'event.roles.awaiting':          { en: 'Waiting for approval.', bg: 'Чака одобрение.' },
  'event.roles.withdraw':          { en: 'Withdraw request', bg: 'Оттегли заявката' },
  'event.roles.withdrawn':         { en: 'Request withdrawn.', bg: 'Заявката е оттеглена.' },
  'event.roles.youAre':            { en: "You're {{role}}", bg: 'Вие сте {{role}}' },
  'event.roles.approved':          { en: 'Approved.', bg: 'Одобрено.' },
  'event.roles.giveUp':            { en: 'Give up role', bg: 'Откажи се от ролята' },
  'event.roles.giveUpTitle':       { en: 'Give up {{role}}?', bg: 'Да се откажете ли от {{role}}?' },
  'event.roles.giveUpBody':        { en: 'The slot opens for others to request.', bg: 'Мястото се освобождава за заявки от други.' },
  'event.roles.giveUpConfirm':     { en: 'Give up', bg: 'Откажи се' },
  'event.roles.keep':              { en: 'Keep it', bg: 'Запази' },
  'event.roles.pillRequested':     { en: 'Your request for {{role}}: options', bg: 'Вашата заявка за {{role}}: опции' },
  'event.roles.pillMine':          { en: 'You hold {{role}}: options', bg: 'Вие сте {{role}}: опции' },
  'event.roles.lateRequest':       { en: 'Requests closed 60 minutes before the start. Ask an admin to change it.', bg: 'Заявките се затвориха 60 минути преди началото. Обърнете се към администратор за промяна.' },
  'event.roles.lateChange':        { en: 'Changes closed 60 minutes before the start. Ask an admin.', bg: 'Промените се затвориха 60 минути преди началото. Обърнете се към администратор.' },
  'event.roles.reason.closed':     { en: 'Requests closed 60 minutes before the start.', bg: 'Заявките се затвориха 60 минути преди началото.' },
  'event.roles.reason.started':    { en: 'This event has started.', bg: 'Събитието вече започна.' },
  'event.roles.reason.holds':      { en: "You're {{role}} at this event. You can hold one role per event.", bg: 'Вие сте {{role}} на това събитие. Може да имате една роля на събитие.' },
  'event.roles.reason.asked':      { en: "You've asked for {{role}}. You can hold one role per event. Withdraw that request to ask for this one.", bg: 'Заявили сте {{role}}. Може да имате една роля на събитие. Оттеглете тази заявка, за да заявите тази.' },
  'event.roles.notUsed':           { en: 'Not used at this event', bg: 'Не се използва на това събитие' },
  'event.roles.requestSent':   { en: 'Request sent for approval', bg: 'Заявката е изпратена за одобрение' },

  // register/join page — event-ended-closed state (T3, 2607-DEV-589)
  'event.register.closed': { en: 'This event has ended and registration is closed.', bg: 'Това събитие приключи и регистрацията е затворена.' },

  // resend link (T3, 2607-DEV-589)
  'event.resend.title':     { en: "Didn't get the link?",                              bg: 'Не получихте връзката?' },
  'event.resend.button':    { en: 'Resend access link',                                 bg: 'Изпрати отново връзката' },
  'event.resend.sending':   { en: 'Sending…',                                           bg: 'Изпращане…' },
  'event.resend.sent':      { en: "If that email is registered, we've sent a new link.", bg: 'Ако имейлът е регистриран, изпратихме нова връзка.' },
  'event.resend.emailPlaceholder': { en: 'you@example.com',                             bg: 'you@example.com' },
} as const


