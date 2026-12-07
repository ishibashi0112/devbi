// Running one action's statement on SQL Server through ADO.NET (Microsoft.Data.SqlClient or System.Data.SqlClient), in
// a transaction of its own that is committed only when the rows it changed are the ones expected. The SQL Server part of
// packages/server/src/write.ts: the same transaction, counts, refusals and messages.
using System;
using System.Collections;
using System.Collections.Generic;
using System.Data.Common;
using System.Reflection;
using System.Text.RegularExpressions;
using System.Threading;
using System.Threading.Tasks;

namespace DevBI.Server
{
    /// <summary>
    /// The database refused the values, on purpose (docs/design/write-back.md 5.5): an error the SQL raised itself
    /// (<c>THROW</c>, <c>RAISERROR</c>: 50000 and up), or a rule of the table (the same key twice, a missing related row,
    /// a CHECK). Its message is for the person who entered the values: 422.
    /// </summary>
    internal sealed class ActionRefusedException : Exception
    {
        public ActionRefusedException(string message, string detail) : base(message)
        {
            Detail = detail;
        }

        /// <summary>What the database said, for the server's log (a rule's message names tables and columns).</summary>
        public string Detail { get; }
    }

    /// <summary>The rows one action's statement changed (null: the database does not say), and whether they were kept.</summary>
    internal sealed class WriteOutcome
    {
        public WriteOutcome(int? rows, bool committed)
        {
            Rows = rows;
            Committed = committed;
        }

        public int? Rows { get; }
        public bool Committed { get; }
    }

    internal static class SqlServerWrite
    {
        private const string SameKey = "同じものがもうあります";
        // a foreign key, both ways: a row that names one that is not there, or one that others still name
        private const string NoRelated = "関係するデータと合いません（ないものを指しているか、ほかのデータから使われています）";
        private const string CheckRule = "値がデータベースの決まりに合いません";
        private static readonly Regex ForeignKey = new Regex("\\b(FOREIGN KEY|REFERENCE)\\b", RegexOptions.CultureInvariant);
        private static readonly Regex Check = new Regex("\\bCHECK\\b", RegexOptions.CultureInvariant);

        /// <summary>
        /// Run one statement (with <c>@p1</c>, <c>@p2</c>, …) on an open connection, in a transaction of its own: any error
        /// ends the whole transaction (<c>SET XACT_ABORT ON</c>, also inside a procedure); the statement's own count (the
        /// last one: a trigger's come first) goes to <paramref name="accept"/>, and the transaction is committed only when
        /// it says yes. Stopped after <paramref name="timeout"/> (<see cref="TimeSpan.Zero"/>: no limit) with a
        /// <see cref="TimeoutException"/>, and then never committed, even when the statement ended first. The database's
        /// own refusals come as <see cref="ActionRefusedException"/>. Not stopped when the browser goes away: a write that
        /// runs to its end is kept (or rolled back) as a whole.
        /// </summary>
        public static async Task<WriteOutcome> WriteAsync(DbConnection connection, string sql, IReadOnlyList<object?> values, TimeSpan timeout, string timeoutHint, Func<int?, bool>? accept)
        {
            SqlServerQuery.CheckTimeout(timeout);
            var transaction = connection.BeginTransaction();
            var limit = new CancellationTokenSource();
            try
            {
                if (timeout > TimeSpan.Zero) limit.CancelAfter(timeout);
                var commandTimeout = timeout > TimeSpan.Zero ? (int)Math.Ceiling(timeout.TotalSeconds) + 10 : 0;
                using (var setup = connection.CreateCommand())
                {
                    setup.Transaction = transaction;
                    setup.CommandText = "SET XACT_ABORT ON; SET NOCOUNT OFF";
                    setup.CommandTimeout = commandTimeout;
                    await setup.ExecuteNonQueryAsync(limit.Token).ConfigureAwait(false);
                }
                int? rows;
                var sets = 0;
                using (var command = connection.CreateCommand())
                {
                    command.Transaction = transaction;
                    // MERGE must end with a ; (on a line of its own: the statement may end in a -- comment)
                    command.CommandText = sql + "\n;";
                    // DevBI stops the statement itself at the time limit; the driver's own limit only in case that fails.
                    command.CommandTimeout = commandTimeout;
                    for (var i = 0; i < values.Count; i++) command.Parameters.Add(SqlServerQuery.Parameter(command, i, values[i]));
                    var counts = new List<int>();
                    var counted = CountStatements(command, counts);
                    int total;
                    using (var reader = await command.ExecuteReaderAsync(limit.Token).ConfigureAwait(false))
                    {
                        do
                        {
                            if (reader.FieldCount > 0) sets++;
                            while (await reader.ReadAsync(limit.Token).ConfigureAwait(false))
                            {
                            }
                        }
                        while (await reader.NextResultAsync(limit.Token).ConfigureAwait(false));
                        total = reader.RecordsAffected;
                    }
                    // A trigger's own counts come first: the statement's is the last. (A driver without StatementCompleted:
                    // the sum of them.)
                    rows = counted ? (counts.Count > 0 ? counts[counts.Count - 1] : (int?)null) : total >= 0 ? total : (int?)null;
                }
                // told to stop: never committed, even when the statement ended first
                if (limit.IsCancellationRequested) throw new OperationCanceledException(limit.Token);
                if (sets > SqlText.ResultSetsAllowed(sql))
                {
                    throw new InvalidOperationException("SQL が、書き込みのほかに結果の行を返しました（; のない 2 つ目の文か、行を返すトリガーがあるかもしれません）。何も書いていません");
                }
                if (accept != null && !accept(rows))
                {
                    transaction.Rollback();
                    return new WriteOutcome(rows, false);
                }
                transaction.Commit();
                return new WriteOutcome(rows, true);
            }
            catch (Exception e)
            {
                // fails when the server already ended the transaction (XACT_ABORT): nothing is left to undo
                try
                {
                    transaction.Rollback();
                }
                catch (Exception)
                {
                }
                if (limit.IsCancellationRequested) throw new TimeoutException(SqlServerQuery.TimeoutMessage(timeout, timeoutHint));
                throw Refusal(e);
            }
            finally
            {
                transaction.Dispose();
                limit.Dispose();
            }
        }

        /// <summary>
        /// Each statement's count as SqlClient reports it (<c>SqlCommand.StatementCompleted</c>, a trigger's statements
        /// too), into <paramref name="counts"/>; false for a driver without that event.
        /// </summary>
        private static bool CountStatements(DbCommand command, List<int> counts)
        {
            var completed = command.GetType().GetEvent("StatementCompleted");
            var type = completed?.EventHandlerType;
            if (completed == null || type == null) return false;
            var counter = new StatementCounter(counts);
            var done = typeof(StatementCounter).GetMethod(nameof(StatementCounter.Done))!;
            completed.AddEventHandler(command, Delegate.CreateDelegate(type, counter, done));
            return true;
        }

        private sealed class StatementCounter
        {
            private readonly List<int> counts;

            public StatementCounter(List<int> counts)
            {
                this.counts = counts;
            }

            public void Done(object sender, EventArgs e)
            {
                if (e.GetType().GetProperty("RecordCount")?.GetValue(e) is int n) counts.Add(n);
            }
        }

        /// <summary>
        /// SQL Server's error numbers for the rules of a table, and errors the SQL raises (THROW, RAISERROR: 50000 and up),
        /// as <see cref="ActionRefusedException"/>: the first error of the statement that says why. Others as they are.
        /// </summary>
        private static Exception Refusal(Exception e)
        {
            foreach (var (number, message) in SqlErrors(e))
            {
                if (number >= 50000) return new ActionRefusedException(message, message);
                if (number == 2627 || number == 2601) return new ActionRefusedException(SameKey, message);
                // the same number for a foreign key and a CHECK; the words stay in English in every language (a constraint's
                // name may hold one of them too, so the foreign key's are looked for first)
                if (number == 547) return new ActionRefusedException(ForeignKey.IsMatch(message) ? NoRelated : Check.IsMatch(message) ? CheckRule : NoRelated, message);
            }
            return e;
        }

        /// <summary>The numbers and messages of a <c>SqlException</c>'s errors, in order (either SqlClient: read by name).</summary>
        private static IEnumerable<(int number, string message)> SqlErrors(Exception e)
        {
            var output = new List<(int, string)>();
            if (e.GetType().GetProperty("Errors", BindingFlags.Public | BindingFlags.Instance)?.GetValue(e) is IEnumerable errors)
            {
                foreach (var x in errors)
                {
                    if (x == null) continue;
                    var type = x.GetType();
                    if (type.GetProperty("Number")?.GetValue(x) is int n) output.Add((n, type.GetProperty("Message")?.GetValue(x) as string ?? ""));
                }
            }
            if (output.Count == 0 && e.GetType().GetProperty("Number", BindingFlags.Public | BindingFlags.Instance)?.GetValue(e) is int number) output.Add((number, e.Message));
            return output;
        }
    }
}
