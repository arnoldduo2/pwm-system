import { useParams } from "react-router";
import { RecordPage } from "../components/RecordPage";

export function Records() {
  const { id } = useParams();
  return (
    <section>
      <h1>Session record</h1>
      {id === undefined ? null : <RecordPage key={id} id={id} />}
    </section>
  );
}
