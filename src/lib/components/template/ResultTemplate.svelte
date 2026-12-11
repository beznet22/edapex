<script lang="ts">
  import ResultHeader from "./ResultHeader.svelte";
  import StudentInfo from "./StudentInfo.svelte";
  import RecordsTable from "./RecordsTable.svelte";
  import ScoreSummary from "./ScoreSummary.svelte";
  import StudentRatings from "./StudentRatings.svelte";
  import TeacherRemark from "./TeacherRemark.svelte";
  import type { Marksheet } from "$lib/schema/marksheet";
  import { isGradersCategory } from "$lib/constants/assessment";

  interface Props {
    data: Marksheet;
  }

  let { data }: Props = $props();
  const { category } = data.student;

  // Check if student type is GRADERS to conditionally show ratings
</script>

<div class="w-full h-full bg-custom">
  <!-- Header Section -->
  <ResultHeader school={data.school} />

  <!-- Student Info Section -->
  <StudentInfo student={data.student} />

  <!-- Records Table -->
  <RecordsTable records={data.records} student={data.student} />

  <!-- Score Summary -->
  {#if category !== "DAYCARE"}
    <ScoreSummary score={data.score} student={data.student} />
  {/if}

  <!-- Student Ratings (for GRADERS only) -->
  {#if isGradersCategory(category) && data.ratings.length > 0}
    <StudentRatings ratings={data.ratings} />
  {/if}

  <!--
    Teacher's Remark — shown for every category, DAYCARE included.

    This used to be gated on `category !== "DAYCARE"`, so a daycare report printed without the
    teacher's comment even though the remark was written and stored. The sentence a teacher writes
    about a three-year-old is the most useful part of that report; scoring is what differs for
    DAYCARE (see ScoreSummary below), not the prose.
  -->
  <TeacherRemark remark={data.remark} />
</div>
