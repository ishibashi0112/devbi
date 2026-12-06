// Turns for a few statements at a time: the others wait in order, at most a while (then a 503), and leave the line
// when their request goes away. packages/server/src/turns.ts.
using System;
using System.Collections.Generic;
using System.Threading;
using System.Threading.Tasks;

namespace DevBI.Server
{
    /// <summary>A request that waited too long for its turn (the API answers 503).</summary>
    internal sealed class TurnTimeoutException : Exception
    {
        public TurnTimeoutException(string message) : base(message)
        {
        }
    }

    internal sealed class Turns
    {
        private readonly object gate = new object();
        private readonly int size;
        private readonly LinkedList<TaskCompletionSource<bool>> line = new LinkedList<TaskCompletionSource<bool>>();
        private int busy;

        public Turns(int size)
        {
            this.size = size;
        }

        /// <summary>Nobody has a turn and nobody waits.</summary>
        public bool Idle
        {
            get
            {
                lock (gate) return busy == 0 && line.Count == 0;
            }
        }

        /// <summary>
        /// Wait for a turn, at most <paramref name="wait"/> (<see cref="Timeout.InfiniteTimeSpan"/>: as long as it takes):
        /// then <see cref="TurnTimeoutException"/> with <paramref name="busyMessage"/>. Give the turn back by disposing the result.
        /// </summary>
        public async Task<IDisposable> TakeAsync(TimeSpan wait, string busyMessage, CancellationToken cancellationToken)
        {
            cancellationToken.ThrowIfCancellationRequested();
            TaskCompletionSource<bool> mine;
            LinkedListNode<TaskCompletionSource<bool>> node;
            lock (gate)
            {
                if (busy < size)
                {
                    busy++;
                    return new Turn(this);
                }
                mine = new TaskCompletionSource<bool>(TaskCreationOptions.RunContinuationsAsynchronously);
                node = line.AddLast(mine);
            }
            using (var timer = wait == Timeout.InfiniteTimeSpan ? null : new CancellationTokenSource(wait))
            using (timer?.Token.Register(() => Leave(node, new TurnTimeoutException(busyMessage))))
            using (cancellationToken.Register(() => Leave(node, new OperationCanceledException(cancellationToken))))
            {
                await mine.Task.ConfigureAwait(false);
            }
            return new Turn(this);
        }

        /// <summary>Out of the line, unless the turn came first.</summary>
        private void Leave(LinkedListNode<TaskCompletionSource<bool>> node, Exception why)
        {
            lock (gate)
            {
                if (node.List == null) return;
                line.Remove(node);
            }
            node.Value.TrySetException(why);
        }

        private void Give()
        {
            TaskCompletionSource<bool>? next = null;
            lock (gate)
            {
                if (line.First != null)
                {
                    // the turn passes on: busy stays as it is
                    next = line.First.Value;
                    line.RemoveFirst();
                }
                else busy--;
            }
            next?.TrySetResult(true);
        }

        private sealed class Turn : IDisposable
        {
            private Turns? turns;

            public Turn(Turns turns)
            {
                this.turns = turns;
            }

            public void Dispose() => Interlocked.Exchange(ref turns, null)?.Give();
        }
    }
}
