/** Executed by macOS osascript only. Never interpolate user content into these scripts. */
export const EVENTS_SCRIPT = String.raw`
ObjC.import('Foundation');
function run(argv) {
  var app = Application('Calendar');
  var calendars = app.calendars();
  var result = { scope: 'metadata', calendars: [], events: [], recurringCount: 0, invalidCount: 0, truncatedCount: 0 };
  var metadataOnly = argv.length > 0 && argv[0] === 'metadata';
  var only = argv.length > 0 && !metadataOnly ? Number(argv[0]) : 0;
  for (var i = 0; i < calendars.length; i++) {
    var cal = calendars[i];
    var title = String(cal.name());
    var color = String(cal.color() || '0,0,0');
    var writable = Boolean(cal.writable());
    result.calendars.push({ id: 'native-calendar-' + (i + 1), title: title, writable: writable, color: color });
  }
  if (metadataOnly) return JSON.stringify(result);
  if (!/^\d+$/.test(argv[0]) || only < 1 || only > calendars.length) throw new Error('DSH_CALENDAR_NOT_FOUND');
  result.scope = 'calendar';
  // A selection response contains only the selected calendar's metadata. The
  // other calendars belong to the metadata request, not this scoped read.
  var info = result.calendars[only - 1];
  result.calendars = [info];
  if (!info.writable) return JSON.stringify(result);
  var c = calendars[only - 1];
  // Bulk property arrays cost one AppleEvent per field. Per-event proxy property
  // access and source()/identifier lookups make large calendars time out.
  var uid = c.events.uid();
  var summary = c.events.summary();
  var starts = c.events.startDate();
  var ends = c.events.endDate();
  var allDays = c.events.alldayEvent();
  var recurrences = c.events.recurrence();
  var locations = c.events.location();
  var notes = c.events.description();
  var count = uid.length;
  if (!Array.isArray(uid) || ![summary, starts, ends, allDays, recurrences, locations, notes].every(function (a) { return Array.isArray(a) && a.length === count; })) {
    throw new Error('DSH_CALENDAR_INVALID_RESPONSE');
  }
  var text = function (value) {
    if (value === null || value === undefined) return '';
    var out = String(value);
    return out === 'null' || out === 'undefined' || out === '[object Object]' ? '' : out;
  };
  for (var j = 0; j < count; j++) {
    try {
      var start = starts[j], end = ends[j];
      if (!(start instanceof Date) || !(end instanceof Date) || !isFinite(start.getTime()) || !isFinite(end.getTime())) { result.invalidCount++; continue; }
      // An unusable interval is an omitted record, not an empty calendar. Leave the original untouched.
      if (end.getTime() <= start.getTime()) { result.invalidCount++; continue; }
      var id = text(uid[j]);
      if (!id) { result.invalidCount++; continue; }
      if (typeof allDays[j] !== 'boolean') { result.invalidCount++; continue; }
      var repeat = recurrences[j];
      if (repeat !== null && repeat !== undefined && !(Array.isArray(repeat) && repeat.length === 0)) {
        result.recurringCount++;
        continue;
      }
      var loc = text(locations[j]), body = text(notes[j]), heading = text(summary[j]);
      if (heading.length > 1000) { result.invalidCount++; continue; }
      if (loc.length > 10000 || body.length > 200000) result.truncatedCount++;
      result.events.push({
        uid: id, calendarIndex: only, calendarTitle: info.title,
        title: heading, start: start.toISOString(), end: end.toISOString(),
        allDay: allDays[j], recurring: false,
        location: loc.slice(0, 10000), notes: body.slice(0, 200000)
      });
    } catch (_) { result.invalidCount++; continue; }
  }
  return JSON.stringify(result);
}`;

export const REMINDERS_SCRIPT = String.raw`
ObjC.import('EventKit');
ObjC.import('Foundation');
function run(argv) {
  var spinLimitMs = 9000;
  if (argv && argv.length > 0) {
    var requested = Number(argv[0]);
    if (isFinite(requested) && requested > 0) spinLimitMs = Math.min(requested, 20000);
  }
  var spins = Math.max(1, Math.ceil(spinLimitMs / 25));
  function waitUntil(check, limit) {
    var count = limit || spins;
    for (var i = 0; i < count && !check(); i++) {
      $.NSRunLoop.currentRunLoop.runUntilDate($.NSDate.dateWithTimeIntervalSinceNow(0.025));
    }
    return check();
  }
  var store = $.EKEventStore.alloc.init;
  // EKAuthorizationStatus: 0 not determined, 1 restricted, 2 denied, 3 full access/authorized, 4 write-only.
  var status = 3;
  if (typeof store.authorizationStatusForEntityType === 'function') {
    var rawStatus = ObjC.unwrap(store.authorizationStatusForEntityType(1));
    status = Number(rawStatus);
  }
  if (status === 0) {
    var requested = false, granted = false, requestCompleted = false;
    if (typeof store.requestFullAccessToRemindersWithCompletionHandler === 'function') {
      store.requestFullAccessToRemindersWithCompletionHandler(function (ok, err) {
        granted = Boolean(ObjC.unwrap(ok)); requestCompleted = true;
      });
    } else if (typeof store.requestAccessToEntityTypeCompletion === 'function') {
      store.requestAccessToEntityTypeCompletion(1, function (ok, err) {
        granted = Boolean(ObjC.unwrap(ok)); requestCompleted = true;
      });
    } else {
      throw new Error('DSH_NATIVE_PERMISSION_DENIED');
    }
    requested = true;
    if (!waitUntil(function () { return requestCompleted; }, spins)) throw new Error('DSH_NATIVE_TIMEOUT');
    if (!granted) throw new Error('DSH_NATIVE_PERMISSION_DENIED');
  } else if (status !== 3 && status !== 4) {
    throw new Error('DSH_NATIVE_PERMISSION_DENIED');
  }
  var rawCals = store.calendarsForEntityType(1);
  if (!rawCals) throw new Error('DSH_CALENDAR_INVALID_RESPONSE');
  var cals = ObjC.unwrap(rawCals) || [];
  if (!Array.isArray(cals)) throw new Error('DSH_CALENDAR_INVALID_RESPONSE');
  var lists = [];
  for (var i = 0; i < cals.length; i++) {
    try {
      var c = cals[i];
      if (!c) throw new Error('DSH_CALENDAR_INVALID_RESPONSE');
      var listId = ObjC.unwrap(c.calendarIdentifier);
      var listTitle = ObjC.unwrap(c.title);
      var listWritable = ObjC.unwrap(c.allowsContentModifications);
      if (typeof listId !== 'string' || !listId || typeof listTitle !== 'string' || typeof listWritable !== 'boolean') throw new Error('DSH_CALENDAR_INVALID_RESPONSE');
      lists.push({ id: listId, title: listTitle, writable: listWritable });
    } catch (_) { throw new Error('DSH_CALENDAR_INVALID_RESPONSE'); }
  }
  var fetched = null;
  var delivered = false;
  var fetchError = null;
  var predicate = store.predicateForRemindersInCalendars(rawCals);
  store.fetchRemindersMatchingPredicateCompletion(predicate, function (items, error) {
    if (error) {
      var message = ObjC.unwrap(error);
      fetchError = message === null || message === undefined ? 'unknown' : String(message);
    }
    fetched = items;
    delivered = true;
  });
  if (!waitUntil(function () { return delivered; })) throw new Error('DSH_NATIVE_TIMEOUT');
  if (fetchError !== null) {
    if (/denied|not authori[sz]ed|not permitted|not allowed|permission|权限/i.test(fetchError)) throw new Error('DSH_NATIVE_PERMISSION_DENIED');
    throw new Error('DSH_CALENDAR_INVALID_RESPONSE');
  }
  // A delivered null or missing record collection is invalid data, not a timeout or a confirmed empty result.
  // No fetched objects is not proof of an empty account; an absent container is invalid data.
  var rows = ObjC.unwrap(fetched);
  if (!rows) throw new Error('DSH_CALENDAR_INVALID_RESPONSE');
  if (!Array.isArray(rows)) throw new Error('DSH_CALENDAR_INVALID_RESPONSE');
  var reminders = [];
  for (var j = 0; j < rows.length; j++) {
    var r = rows[j];
    try {
      if (!r) throw new Error('DSH_CALENDAR_INVALID_RESPONSE');
      var title = ObjC.unwrap(r.title);
      var notes = ObjC.unwrap(r.notes);
      var cal = r.calendar;
      if (!cal) throw new Error('DSH_CALENDAR_INVALID_RESPONSE');
      var reminderId = ObjC.unwrap(r.calendarItemIdentifier);
      var calId = ObjC.unwrap(cal.calendarIdentifier);
      var completeFlag = ObjC.unwrap(r.completed);
      if (typeof reminderId !== 'string' || !reminderId || typeof calId !== 'string' || !calId || typeof completeFlag !== 'boolean') throw new Error('DSH_CALENDAR_INVALID_RESPONSE');
      if (title !== null && title !== undefined && typeof title !== 'string') throw new Error('DSH_CALENDAR_INVALID_RESPONSE');
      var row = { id: reminderId, listId: calId, title: title === null || title === undefined ? '' : title, completed: completeFlag };
      if (notes !== null && notes !== undefined) {
        if (typeof notes !== 'string' || notes.length > 200000) throw new Error('DSH_CALENDAR_INVALID_RESPONSE');
        if (notes.length > 0) row.notes = notes;
      }
      var due = ObjC.unwrap(r.dueDate);
      if (due !== null && due !== undefined) row.due = new Date(due.getTime()).toISOString();
      var done = ObjC.unwrap(r.completionDate);
      if (done !== null && done !== undefined) row.completedAt = new Date(done.getTime()).toISOString();
      var priority = ObjC.unwrap(r.priority);
      if (priority !== null && priority !== undefined) {
        if (typeof priority !== 'number') throw new Error('DSH_CALENDAR_INVALID_RESPONSE');
        row.priority = priority;
      }
      reminders.push(row);
    } catch (_) { throw new Error('DSH_CALENDAR_INVALID_RESPONSE'); }
  }
  return JSON.stringify({ lists: lists, reminders: reminders });
}`;
